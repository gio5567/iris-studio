import { describe, expect, test } from 'vitest'
import type { Ellipse, Raster } from '../core/types'
import { makeSyntheticEye } from '../demo/syntheticIris'
import { detectIris, detectIrisSync, getLastDetection, type IrisDetection } from './index'

type Truth = { iris: Ellipse; pupil: Ellipse }
const COLORS = ['blue', 'green', 'brown', 'grey'] as const

/** Afwijkingen als fractie van de irisstraal. */
function errors(d: IrisDetection, t: Truth) {
  const R = (t.iris.rx + t.iris.ry) / 2
  const axes = (a: Ellipse, b: Ellipse) =>
    Math.max(Math.abs(Math.max(a.rx, a.ry) - Math.max(b.rx, b.ry)), Math.abs(Math.min(a.rx, a.ry) - Math.min(b.rx, b.ry))) / R
  return {
    irisCentre: Math.hypot(d.iris.cx - t.iris.cx, d.iris.cy - t.iris.cy) / R,
    irisRadius: axes(d.iris, t.iris),
    pupilCentre: Math.hypot(d.pupil.cx - t.pupil.cx, d.pupil.cy - t.pupil.cy) / R,
    pupilRadius: axes(d.pupil, t.pupil),
  }
}

function expectOnTarget(d: IrisDetection, t: Truth) {
  const e = errors(d, t)
  expect(e.irisCentre).toBeLessThan(0.02)
  expect(e.irisRadius).toBeLessThan(0.03)
  expect(e.pupilCentre).toBeLessThan(0.05)
  expect(e.pupilRadius).toBeLessThan(0.05)
  expect(d.confidence).toBeGreaterThan(0.6)
}

function crop(r: Raster, t: Truth, x0: number, y0: number, w: number, h: number): [Raster, Truth] {
  const data = new Uint16Array(w * h * 4)
  for (let y = 0; y < h; y++) data.set(r.data.subarray(((y + y0) * r.width + x0) * 4, ((y + y0) * r.width + x0 + w) * 4), y * w * 4)
  const sh = (e: Ellipse) => ({ ...e, cx: e.cx - x0, cy: e.cy - y0 })
  return [{ width: w, height: h, data }, { iris: sh(t.iris), pupil: sh(t.pupil) }]
}

/** Druk de foto horizontaal samen: zo ontstaat een oog dat schuin gefotografeerd lijkt. */
function squeezeX(r: Raster, t: Truth, k: number): [Raster, Truth] {
  const w = Math.round(r.width * k)
  const data = new Uint16Array(w * r.height * 4)
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.min(r.width - 1, (x + 0.5) / k - 0.5)
      const xa = Math.max(0, Math.floor(sx))
      const xb = Math.min(r.width - 1, xa + 1)
      const f = sx - xa
      for (let c = 0; c < 4; c++) data[(y * w + x) * 4 + c] = r.data[(y * r.width + xa) * 4 + c] * (1 - f) + r.data[(y * r.width + xb) * 4 + c] * f
    }
  }
  const sh = (e: Ellipse) => ({ ...e, cx: (e.cx + 0.5) * k - 0.5, rx: e.rx * k })
  return [{ width: w, height: r.height, data }, { iris: sh(t.iris), pupil: sh(t.pupil) }]
}

function tone(r: Raster, gamma: number, gain: number): Raster {
  const data = new Uint16Array(r.data.length)
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) data[i + c] = Math.min(65535, Math.pow(r.data[i + c] / 65535, gamma) * gain * 65535)
    data[i + 3] = 65535
  }
  return { ...r, data }
}

/** Een zwaar bovenooglid dat tot `frac` irisstralen boven het midden zakt. */
function heavyLid(r: Raster, t: Truth, frac: number): Raster {
  const data = r.data.slice()
  const R = t.iris.rx
  for (let x = 0; x < r.width; x++) {
    const nx = (x - t.iris.cx) / R
    const yl = t.iris.cy - R * (frac - 0.12 * nx * nx)
    for (let y = 0; y < Math.min(r.height, yl); y++) {
      const i = (y * r.width + x) * 4
      data[i] = 0.78 * 65535
      data[i + 1] = 0.56 * 65535
      data[i + 2] = 0.47 * 65535
    }
  }
  return { ...r, data }
}

function grey(fn: (x: number, y: number) => number): Raster {
  const w = 600
  const h = 400
  const data = new Uint16Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = Math.max(0, Math.min(1, fn(x, y))) * 65535
      data.set([v, v, v, 65535], (y * w + x) * 4)
    }
  }
  return { width: w, height: h, data }
}

const eyeOf = (seed: number, color: (typeof COLORS)[number], extra = {}) => makeSyntheticEye({ width: 1068, height: 712, seed, color, ...extra })

describe('detectIris', () => {
  for (const color of COLORS) {
    test(`vindt iris en pupil: ${color}`, () => {
      const variants = [
        { eyelids: true, reflections: true, noise: 0.012 },
        { eyelids: false, reflections: false, noise: 0.012 },
        { eyelids: true, reflections: true, noise: 0.05 },
      ]
      variants.forEach((v, i) => {
        const eye = eyeOf(20 + i * 5 + COLORS.indexOf(color), color, v)
        expectOnTarget(detectIrisSync(eye.raster), eye.truth)
      })
    }, 60000)
  }

  test('iris die boven en onder buiten beeld valt', () => {
    const eye = eyeOf(4, 'brown')
    const R = eye.truth.iris.rx
    const [r, t] = crop(eye.raster, eye.truth, 0, Math.round(eye.truth.iris.cy - 0.85 * R), eye.raster.width, Math.round(1.75 * R))
    expectOnTarget(detectIrisSync(r), t)
  }, 60000)

  test('zwaar bovenooglid tot dicht bij de pupil', () => {
    const eye = eyeOf(6, 'blue')
    const d = detectIrisSync(heavyLid(eye.raster, eye.truth, 0.4))
    expectOnTarget(d, eye.truth)
  }, 60000)

  test('donkere foto met weinig contrast, en onderbelicht', () => {
    const eye = eyeOf(9, 'brown')
    expectOnTarget(detectIrisSync(tone(eye.raster, 2.2, 1)), eye.truth)
    expectOnTarget(detectIrisSync(tone(eye.raster, 1, 0.35)), eye.truth)
  }, 60000)

  test('schuin gefotografeerd oog geeft ellipsen', () => {
    const eye = eyeOf(12, 'green')
    const [r, t] = squeezeX(eye.raster, eye.truth, 0.88)
    const d = detectIrisSync(r)
    expectOnTarget(d, t)
    expect(d.iris.rx / d.iris.ry).toBeLessThan(0.93)
    expect(Math.abs(d.iris.rotation)).toBeLessThan(0.1)
  }, 60000)

  test('een recht gefotografeerd oog blijft een cirkel', () => {
    const eye = eyeOf(2, 'grey')
    const d = detectIrisSync(eye.raster)
    expect(d.iris.rx).toBe(d.iris.ry)
    expect(d.pupil.rx).toBe(d.pupil.ry)
  }, 60000)

  test('masker dekt het ooglid en laat de vrije iris met rust', () => {
    for (const eyelids of [true, false]) {
      const eye = eyeOf(3, 'blue', { eyelids })
      const m = detectIrisSync(eye.raster).occlusion!
      const { cx, cy, rx: R } = eye.truth.iris
      let lid = 0
      let lidHit = 0
      let clear = 0
      let clearHit = 0
      for (let y = 0; y < eye.raster.height; y += 2) {
        for (let x = 0; x < eye.raster.width; x += 2) {
          if (Math.hypot(x - cx, y - cy) > 0.97 * R) continue
          if (Math.hypot(x - eye.truth.pupil.cx, y - eye.truth.pupil.cy) < eye.truth.pupil.rx * 1.1) continue
          const mx = Math.min(m.width - 1, Math.floor(((x + 0.5) / eye.raster.width) * m.width))
          const my = Math.min(m.height - 1, Math.floor(((y + 0.5) / eye.raster.height) * m.height))
          const hit = m.data[my * m.width + mx] > 127 ? 1 : 0
          const nx = (x - cx) / R
          const lidY = cy - R * (0.78 - 0.16 * nx * nx)
          if (eyelids && y < lidY - 0.02 * R) {
            lid++
            lidHit += hit
          } else if (!eyelids || y > lidY + 0.32 * R) {
            clear++
            clearHit += hit
          }
        }
      }
      if (eyelids) expect(lidHit / lid).toBeGreaterThan(0.95)
      expect(clearHit / clear).toBeLessThan(0.01)
    }
  }, 60000)

  test('geen oog in beeld geeft een lage zekerheid', () => {
    let seed = 1
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    expect(detectIrisSync(grey(() => 0.5)).confidence).toBeLessThan(0.4)
    expect(detectIrisSync(grey((x, y) => x / 900 + y / 1200)).confidence).toBeLessThan(0.4)
    expect(detectIrisSync(grey((x) => (Math.floor(x / 60) % 2) * 0.8 + 0.1)).confidence).toBeLessThan(0.4)
    expect(detectIrisSync(grey(rnd)).confidence).toBeLessThan(0.4)
  }, 60000)

  test('de asynchrone versie geeft hetzelfde en onthoudt het resultaat', async () => {
    const eye = makeSyntheticEye({ width: 534, height: 356, seed: 7 })
    const a = await detectIris(eye.raster)
    expect(getLastDetection(eye.raster)).toBe(a)
    const b = detectIrisSync(eye.raster)
    expect(a.iris).toEqual(b.iris)
    expect(a.pupil).toEqual(b.pupil)
    expectOnTarget(a, eye.truth)
  }, 60000)
})
