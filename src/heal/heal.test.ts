import { describe, expect, test } from 'vitest'
import type { Raster } from '../core/types'
import { makeSyntheticEye, type SyntheticEyeOptions } from '../demo/syntheticIris'
import { detectReflections } from './detect'
import { healMask, type ExcludeMask, type EyeGeometry, type HealResult } from './inpaint'
import { cropWithPatches, rasterizeStroke, runHealJob } from './job'

const COLORS = ['blue', 'green', 'brown', 'grey'] as const

function applyPatches(src: Raster, patches: HealResult[]): Raster {
  return cropWithPatches(src, patches, { x: 0, y: 0, width: src.width, height: src.height })
}

/** Waar verschilt de foto met reflecties van de foto zonder? (de echte reflectie, met gloed) */
function reflectionArea(dirty: Raster, clean: Raster, threshold: number): Uint8Array {
  const n = dirty.width * dirty.height
  const m = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const d = Math.abs(dirty.data[i * 4] - clean.data[i * 4]) + Math.abs(dirty.data[i * 4 + 1] - clean.data[i * 4 + 1]) + Math.abs(dirty.data[i * 4 + 2] - clean.data[i * 4 + 2])
    if (d / 3 / 65535 > threshold) m[i] = 1
  }
  return m
}

/** Gemiddelde absolute fout (0..1) binnen een gebied. */
function mae(a: Raster, b: Raster, area: Uint8Array): number {
  let sum = 0
  let n = 0
  for (let i = 0; i < area.length; i++) {
    if (!area[i]) continue
    for (let c = 0; c < 3; c++) sum += Math.abs(a.data[i * 4 + c] - b.data[i * 4 + c])
    n += 3
  }
  return n ? sum / n / 65535 : 0
}

/**
 * Toonfout: gemiddeld verschil tussen de gemiddelden van blokjes (ongeveer 1/12 van de irisstraal)
 * pixels. Meet of kleur en helderheid kloppen, los van de precieze vezels.
 * Met alleen `a` (b weggelaten): hoe ver de pixels van `a` van hun eigen
 * blokgemiddelde liggen; dat is de fout die een volmaakt getinte maar
 * volkomen gladde opvulling zou hebben.
 */
function toneError(a: Raster, b: Raster | null, area: Uint8Array): number {
  const { width, height } = a
  const T = Math.max(12, Math.round(a.height / 30) & ~1)
  let sum = 0
  let n = 0
  for (let ty = 0; ty + T <= height; ty += T / 2) {
    for (let tx = 0; tx + T <= width; tx += T / 2) {
      let full = true
      for (let y = ty; y < ty + T && full; y++) for (let x = tx; x < tx + T; x++) if (!area[y * width + x]) { full = false; break }
      if (!full) continue
      for (let c = 0; c < 3; c++) {
        let ma = 0
        let mb = 0
        for (let y = ty; y < ty + T; y++) for (let x = tx; x < tx + T; x++) {
          ma += a.data[(y * width + x) * 4 + c]
          if (b) mb += b.data[(y * width + x) * 4 + c]
        }
        ma /= T * T
        mb /= T * T
        if (b) {
          sum += Math.abs(ma - mb) / 65535
          n++
        } else {
          for (let y = ty; y < ty + T; y++) for (let x = tx; x < tx + T; x++) {
            sum += Math.abs(a.data[(y * width + x) * 4 + c] - ma) / 65535
            n++
          }
        }
      }
    }
  }
  return n ? sum / n : 0
}

/** Gemiddelde lokale standaardafwijking (venster 7x7, groen kanaal) binnen een gebied: maat voor vezelcontrast. */
function localContrast(img: Raster, area: Uint8Array, also?: (x: number, y: number) => boolean): number {
  const { width, height } = img
  let total = 0
  let n = 0
  for (let y = 4; y < height - 4; y += 2) {
    for (let x = 4; x < width - 4; x += 2) {
      if (!area[y * width + x]) continue
      if (also && !also(x, y)) continue
      let s = 0
      let s2 = 0
      let ok = true
      for (let dy = -3; dy <= 3 && ok; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          if (!area[(y + dy) * width + x + dx]) {
            ok = false
            break
          }
          const v = img.data[((y + dy) * width + x + dx) * 4 + 1] / 65535
          s += v
          s2 += v * v
        }
      }
      if (!ok) continue
      total += Math.sqrt(Math.max(0, s2 / 49 - (s / 49) * (s / 49)))
      n++
    }
  }
  return n ? total / n : 0
}

function eyePair(opts: SyntheticEyeOptions) {
  const dirty = makeSyntheticEye({ ...opts, reflections: true })
  const clean = makeSyntheticEye({ ...opts, reflections: false })
  return { dirty: dirty.raster, clean: clean.raster, geom: dirty.truth as EyeGeometry }
}

function report(label: string, values: Record<string, number>) {
  const parts = Object.entries(values).map(([k, v]) => `${k}=${v.toFixed(4)}`)
  console.log(`[heal] ${label}: ${parts.join('  ')}`)
}

function pupilDist(geom: EyeGeometry, x: number, y: number): number {
  return Math.hypot(x - geom.pupil.cx, y - geom.pupil.cy) / geom.pupil.rx
}

/** Masker van ooglid en wimpers (zoals stap 2 dat levert), afgeleid uit hetzelfde oog zonder oogleden. */
function lidMask(opts: SyntheticEyeOptions): ExcludeMask {
  const a = makeSyntheticEye({ ...opts, noise: 0, reflections: false, eyelids: true }).raster
  const b = makeSyntheticEye({ ...opts, noise: 0, reflections: false, eyelids: false }).raster
  const { width, height } = a
  const raw = new Uint8Array(width * height)
  for (let i = 0; i < raw.length; i++) if (Math.abs(a.data[i * 4 + 1] - b.data[i * 4 + 1]) > 0.03 * b.data[i * 4 + 1] + 200) raw[i] = 1
  const data = new Uint8Array(width * height)
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      let m = 0
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) m |= raw[(y + dy) * width + x + dx]
      if (m) data[y * width + x] = 255
    }
  }
  return { x: 0, y: 0, width, height, scale: 1, data }
}

function evaluate(label: string, opts: SyntheticEyeOptions, useLidMask = false) {
  const { dirty, clean, geom } = eyePair(opts)
  const exclude = useLidMask ? lidMask(opts) : undefined
  const found = detectReflections(dirty, geom)
  expect(found, 'reflecties gevonden').not.toBeNull()
  expect(found!.count).toBeGreaterThanOrEqual(2)
  const patches = healMask(dirty, geom, found!.mask, exclude)
  const healed = applyPatches(dirty, patches)

  const noise = opts.noise ?? 0
  const area = reflectionArea(dirty, clean, 0.02 + noise * 4)
  // Wat achter ooglid of wimpers ligt wordt in stap 2 weggesneden en telt niet mee.
  if (exclude) for (let i = 0; i < area.length; i++) if (exclude.data[i]) area[i] = 0
  const before = mae(dirty, clean, area)
  const after = mae(healed, clean, area)
  const toneBefore = toneError(dirty, clean, area)
  const toneAfter = toneError(healed, clean, area)

  // Het masker moet de hele reflectie dekken.
  let missed = 0
  let areaCount = 0
  for (let i = 0; i < area.length; i++) {
    if (!area[i]) continue
    areaCount++
    const x = i % dirty.width
    const y = (i - x) / dirty.width
    const m = found!.mask
    const inMask = x >= m.x && y >= m.y && x < m.x + m.width && y < m.y + m.height && m.data[(y - m.y) * m.width + (x - m.x)] > 0
    if (!inMask) missed++
  }

  // Vezelcontrast in het irisdeel van de reflectie (buiten de pupil).
  const inIris = (x: number, y: number) => pupilDist(geom, x, y) > 1.12
  const cTruth = localContrast(clean, area, inIris)
  const cHealed = localContrast(healed, area, inIris)

  // Pupil: het deel van de reflectie dat over de pupil lag moet donker zijn.
  let pupilMax = 0
  let pupilSum = 0
  let pupilN = 0
  for (let i = 0; i < area.length; i++) {
    if (!area[i]) continue
    const x = i % dirty.width
    const y = (i - x) / dirty.width
    if (pupilDist(geom, x, y) > 0.9) continue
    const v = Math.max(healed.data[i * 4], healed.data[i * 4 + 1], healed.data[i * 4 + 2]) / 65535
    pupilMax = Math.max(pupilMax, v)
    pupilSum += v
    pupilN++
  }
  const pupilMean = pupilN ? pupilSum / pupilN : 0

  // Pupilrand rond: op een ring net binnen en net buiten de rand, binnen het gebied.
  let innerSum = 0
  let innerN = 0
  let outerSum = 0
  let outerN = 0
  for (let i = 0; i < area.length; i++) {
    if (!area[i]) continue
    const x = i % dirty.width
    const y = (i - x) / dirty.width
    const pd = pupilDist(geom, x, y)
    const v = healed.data[i * 4 + 1] / 65535
    if (pd > 0.8 && pd < 0.93) {
      innerSum += v
      innerN++
    } else if (pd > 1.1 && pd < 1.25) {
      outerSum += v
      outerN++
    }
  }

  report(label, {
    maeVoor: before,
    maeNa: after,
    maeGladdeVulling: toneError(clean, null, area),
    toonVoor: toneBefore,
    toonNa: toneAfter,
    verbetering: before / Math.max(1e-9, after),
    contrastEcht: cTruth,
    contrastHersteld: cHealed,
    contrastVerhouding: cHealed / Math.max(1e-9, cTruth),
    pupilGem: pupilMean,
    pupilMax,
    gemist: missed / Math.max(1, areaCount),
    stukjes: patches.length,
  })

  expect(missed / Math.max(1, areaCount)).toBeLessThan(0.002)
  expect(after).toBeLessThan(before / 2.5)
  expect(toneAfter).toBeLessThan(toneBefore / 4)
  expect(toneAfter).toBeLessThan(0.11)
  expect(cHealed / cTruth).toBeGreaterThan(0.6)
  expect(cHealed / cTruth).toBeLessThan(1.6)
  if (pupilN > 20) {
    expect(pupilMean).toBeLessThan(0.06 + noise)
    expect(pupilMax).toBeLessThan(0.2 + noise * 4)
  }
  if (innerN > 20 && outerN > 20) {
    expect(innerSum / innerN).toBeLessThan(0.08 + noise)
    expect(outerSum / outerN).toBeGreaterThan(innerSum / innerN + 0.05)
  }
  return { before, after }
}

describe('reflecties zoeken en weghalen', () => {
  for (const color of COLORS) {
    for (const seed of [1, 2, 3]) {
      test(`schoon, ${color}, seed ${seed}`, () => {
        evaluate(`schoon ${color} #${seed}`, { width: 1068, height: 712, seed, color, noise: 0 })
      })
    }
    test(`met ruis, ${color}`, () => {
      evaluate(`ruis ${color} #4`, { width: 1068, height: 712, seed: 4, color, noise: 0.02 })
    })
  }

  for (const color of ['blue', 'grey'] as const) {
    test(`met ruis en met het masker van ooglid en wimpers, ${color}`, () => {
      evaluate(`ruis + masker ${color} #4`, { width: 1068, height: 712, seed: 4, color, noise: 0.02 }, true)
    })
  }

  test('zonder oogleden en op volle demo-grootte', () => {
    evaluate('demo-grootte blauw #7', { seed: 7, color: 'blue', noise: 0.012, eyelids: false })
  }, 60_000)
})

describe('detectie', () => {
  test('vindt niets in een oog zonder reflecties', () => {
    for (const color of COLORS) {
      const eye = makeSyntheticEye({ width: 1068, height: 712, seed: 5, color, reflections: false, noise: 0.012 })
      expect(detectReflections(eye.raster, eye.truth), color).toBeNull()
    }
  })

  test('vindt niets in een donker (onderbelicht) oog zonder reflecties', () => {
    const eye = makeSyntheticEye({ width: 1068, height: 712, seed: 6, color: 'grey', reflections: false, noise: 0.01 })
    const d = eye.raster.data
    for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) d[i + c] *= 0.6
    expect(detectReflections(eye.raster, eye.truth)).toBeNull()
  })
})

describe('herstelpenseel', () => {
  test('een geverfde plek in een schone iris blijft dicht bij het origineel en houdt structuur', () => {
    const eye = makeSyntheticEye({ width: 1068, height: 712, seed: 8, color: 'green', reflections: false, noise: 0.012 })
    const { iris } = eye.truth
    const cx = iris.cx + iris.rx * 0.62
    const cy = iris.cy + iris.ry * 0.25
    const mask = rasterizeStroke([cx - 20, cy - 25, cx + 15, cy + 30], 50, eye.raster)!
    const res = runHealJob({ crop: eye.raster, offsetX: 0, offsetY: 0, geometry: eye.truth, mask })
    expect(res.patches.length).toBe(1)
    const healed = applyPatches(eye.raster, res.patches)
    const area = new Uint8Array(eye.raster.width * eye.raster.height)
    for (let y = 0; y < mask.height; y++) for (let x = 0; x < mask.width; x++) if (mask.data[y * mask.width + x]) area[(y + mask.y) * eye.raster.width + x + mask.x] = 1
    const err = mae(healed, eye.raster, area)
    const cT = localContrast(eye.raster, area)
    const cH = localContrast(healed, area)
    report('penseel groen #8', { mae: err, contrastEcht: cT, contrastHersteld: cH, verhouding: cH / cT })
    expect(err).toBeLessThan(0.12)
    expect(cH / cT).toBeGreaterThan(0.4)
    expect(cH / cT).toBeLessThan(1.6)
    // Buiten het stukje verandert er niets.
    const p = res.patches[0]
    expect(p.raster.data[3]).toBe(0)
  })

  test('een witte vlek midden op de pupil wordt weer donker (hele cirkel)', () => {
    const eye = makeSyntheticEye({ width: 1068, height: 712, seed: 9, color: 'brown', reflections: false, noise: 0.01 })
    const clean = { ...eye.raster, data: eye.raster.data.slice() }
    const { pupil } = eye.truth
    const r = pupil.rx * 0.45
    const d = eye.raster.data
    for (let y = Math.floor(pupil.cy - r); y <= pupil.cy + r; y++) {
      for (let x = Math.floor(pupil.cx - r); x <= pupil.cx + r; x++) {
        if (Math.hypot(x - pupil.cx - 3, y - pupil.cy + 2) < r * 0.9) for (let c = 0; c < 3; c++) d[(y * eye.raster.width + x) * 4 + c] = 64000
      }
    }
    const res = runHealJob({ crop: eye.raster, offsetX: 0, offsetY: 0, geometry: eye.truth })
    expect(res.patches.length).toBe(1)
    const healed = applyPatches(eye.raster, res.patches)
    const area = reflectionArea(eye.raster, clean, 0.05)
    const before = mae(eye.raster, clean, area)
    const after = mae(healed, clean, area)
    report('vlek op pupil', { maeVoor: before, maeNa: after })
    expect(after).toBeLessThan(0.03)
  })

  test('werkt ook op een uitsnede met verschoven coordinaten', () => {
    const { dirty, clean, geom } = eyePair({ width: 1068, height: 712, seed: 2, color: 'blue', noise: 0 })
    const rect = { x: 150, y: 60, width: 760, height: 600 }
    const crop = cropWithPatches(dirty, [], rect)
    const res = runHealJob({ crop, offsetX: rect.x, offsetY: rect.y, geometry: geom })
    expect(res.patches.length).toBe(2)
    const healed = applyPatches(dirty, res.patches)
    const area = reflectionArea(dirty, clean, 0.02)
    expect(mae(healed, clean, area)).toBeLessThan(mae(dirty, clean, area) / 3)
  })
})

describe('snelheid', () => {
  test('reflectie van ongeveer 300 x 400 px op een foto van 12 megapixel', () => {
    const eye = makeSyntheticEye({ width: 4272, height: 2848, seed: 3, color: 'blue', noise: 0.012, eyelids: false })
    const t0 = performance.now()
    const found = detectReflections(eye.raster, eye.truth)
    const t1 = performance.now()
    expect(found).not.toBeNull()
    const patches = healMask(eye.raster, eye.truth, found!.mask)
    const t2 = performance.now()
    const sizes = patches.map((p) => `${p.raster.width}x${p.raster.height}`).join(', ')
    console.log(`[heal] 12 MP: zoeken ${(t1 - t0).toFixed(0)} ms, herstellen ${(t2 - t1).toFixed(0)} ms, stukjes: ${sizes}`)
    expect(patches.length).toBe(2)
    expect(t2 - t0).toBeLessThan(8000) // ruim: tests draaien tegelijk, de grens vangt alleen grove vertraging
  }, 120_000)
})
