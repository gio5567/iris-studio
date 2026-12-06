import { describe, expect, test } from 'vitest'
import type { Raster } from '../core/types'
import { makeSyntheticEye } from '../demo/syntheticIris'
import { focusStack, focusStackDetailed, focusStackFrames, stackOrder, StackError } from './index'
import { focusStackSync } from './stacker'

// ---------------------------------------------------------------------------
// Testbeelden: hetzelfde oog (zelfde seed), elke foto scherp in een andere ring.
// ---------------------------------------------------------------------------

const W = 1068
const H = 712
const NOISE = 0.004
const base = { width: W, height: H, seed: 5, noise: 0 }
const RINGS = [
  { center: 0.275, width: 0.55 }, // scherp van het midden tot 0.55 x de irisstraal
  { center: 0.675, width: 0.25 }, // 0.55 .. 0.80
  { center: 1.05, width: 0.5 }, // 0.80 .. 1.30
]
/** Meetzones (in irisstralen), elk binnen een van de ringen; de laatste is de hele iris. */
const ZONES: [number, number][] = [
  [0.4, 0.52],
  [0.58, 0.77],
  [0.83, 1.0],
  [0.36, 1.0],
]

const reference = makeSyntheticEye(base)
const iris = reference.truth.iris
const pupil = reference.truth.pupil
const cleanFrames = RINGS.map((focusRing) => makeSyntheticEye({ ...base, focusRing }).raster)

let seed = 99
function rnd() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}

/** Elke foto zijn eigen sensorruis. */
function withNoise(r: Raster): Raster {
  const d = r.data.slice()
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = d[i + c] + (rnd() + rnd() + rnd() - 1.5) * 2 * NOISE * 65535
      d[i + c] = v < 0 ? 0 : v > 65535 ? 65535 : v
    }
  }
  return { width: r.width, height: r.height, data: d }
}

interface Known {
  dx: number
  dy: number
  scale: number
  rotation: number
}

/**
 * Maak een foto die verschoven, vergroot en gedraaid is: een punt p van het
 * origineel komt terecht op q = midden + scale * R(rotation) * (p - midden) + (dx, dy).
 * Eigen, onafhankelijke bemonstering (bicubisch).
 */
function transformed(src: Raster, t: Known): Raster {
  const out = new Uint16Array(src.data.length)
  const cx = W / 2
  const cy = H / 2
  const cs = Math.cos(t.rotation) / t.scale
  const sn = Math.sin(t.rotation) / t.scale
  const cub = (f: number) => [-0.5 * f * f * f + f * f - 0.5 * f, 1.5 * f * f * f - 2.5 * f * f + 1, -1.5 * f * f * f + 2 * f * f + 0.5 * f, 0.5 * f * f * f - 0.5 * f * f]
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const qx = x + 0.5 - cx - t.dx
      const qy = y + 0.5 - cy - t.dy
      const u = cx + cs * qx + sn * qy - 0.5
      const v = cy - sn * qx + cs * qy - 0.5
      const iu = Math.floor(u)
      const iv = Math.floor(v)
      const wx = cub(u - iu)
      const wy = cub(v - iv)
      for (let c = 0; c < 3; c++) {
        let s = 0
        for (let k = 0; k < 4; k++) {
          const yy = Math.min(H - 1, Math.max(0, iv - 1 + k))
          for (let m = 0; m < 4; m++) {
            const xx = Math.min(W - 1, Math.max(0, iu - 1 + m))
            s += wy[k] * wx[m] * src.data[(yy * W + xx) * 4 + c]
          }
        }
        out[(y * W + x) * 4 + c] = Math.min(65535, Math.max(0, s))
      }
      out[(y * W + x) * 4 + 3] = 65535
    }
  }
  return { width: W, height: H, data: out }
}

const lum = (r: Raster, i: number) => (0.2126 * r.data[i * 4] + 0.7152 * r.data[i * 4 + 1] + 0.0722 * r.data[i * 4 + 2]) / 65535

/** Scherpte in een ring: gemiddelde gradient-energie ten opzichte van de overal scherpe referentie (1 = even scherp). */
function sharpness(r: Raster, zone: [number, number]): number {
  const energy = (img: Raster) => {
    let s = 0
    let n = 0
    for (let y = 2; y < H - 2; y++) {
      for (let x = 2; x < W - 2; x++) {
        const d = Math.hypot(x - iris.cx, y - iris.cy) / iris.rx
        if (d < zone[0] || d >= zone[1]) continue
        const i = y * W + x
        const gx = lum(img, i + 1) - lum(img, i - 1)
        const gy = lum(img, i + W) - lum(img, i - W)
        s += gx * gx + gy * gy
        n++
      }
    }
    return s / n
  }
  return energy(r) / energy(reference.raster)
}

/** PSNR (dB) ten opzichte van de referentie, binnen de iris. */
function psnr(r: Raster): number {
  let se = 0
  let n = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (Math.hypot(x - iris.cx, y - iris.cy) / iris.rx > 1) continue
      const i = (y * W + x) * 4
      for (let c = 0; c < 3; c++) {
        const d = (r.data[i + c] - reference.raster.data[i + c]) / 65535
        se += d * d
        n++
      }
    }
  }
  return 10 * Math.log10(n / se)
}

/** Grootste afwijking van de referentie in een band rond de pupilrand (halo's en naden zouden hier opvallen). */
function worstAtPupilEdge(r: Raster): number {
  let worst = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - pupil.cx, y - pupil.cy) / pupil.rx
      if (d < 0.8 || d > 1.2) continue
      worst = Math.max(worst, Math.abs(lum(r, y * W + x) - lum(reference.raster, y * W + x)))
    }
  }
  return worst
}

const fmt = (r: Raster) => `PSNR ${psnr(r).toFixed(2)} dB, scherpte per zone ${ZONES.map((z) => sharpness(r, z).toFixed(3)).join(' / ')}`

// ---------------------------------------------------------------------------

describe('focus stacking', () => {
  test('het resultaat is overal scherp: scherper dan elke losse foto en dicht bij de referentie', () => {
    const frames = cleanFrames.map(withNoise)
    const t0 = performance.now()
    const { raster, frames: info } = focusStackSync(frames)
    const ms = performance.now() - t0
    console.log(`[stack, zonder verschuiving, ${W} x ${H}, ${ms.toFixed(0)} ms]`)
    frames.forEach((f, i) => console.log(`  foto ${i + 1}: ${fmt(f)}`))
    console.log(`  samengevoegd: ${fmt(raster)} | grootste afwijking pupilrand ${(worstAtPupilEdge(raster) * 100).toFixed(2)}%`)

    expect(raster.width).toBe(W)
    expect(raster.height).toBe(H)
    expect(info.every((f) => f.used)).toBe(true)
    // In elke zone bijna zo scherp als de referentie (en dus als de scherpste foto daar).
    for (const z of ZONES) expect(sharpness(raster, z)).toBeGreaterThan(0.95)
    for (const z of ZONES) expect(sharpness(raster, z)).toBeLessThan(1.08)
    // Over de hele iris duidelijk scherper dan elke losse foto, en veel dichter bij de referentie.
    const whole = ZONES[3]
    const bestSingle = Math.max(...frames.map((f) => sharpness(f, whole)))
    expect(sharpness(raster, whole)).toBeGreaterThan(bestSingle + 0.1)
    const bestPsnr = Math.max(...frames.map(psnr))
    expect(psnr(raster)).toBeGreaterThan(bestPsnr + 8)
    expect(psnr(raster)).toBeGreaterThan(44)
    // Elke losse foto is in minstens een zone veel onscherper dan het resultaat.
    for (const f of frames) {
      expect(Math.max(...ZONES.slice(0, 3).map((z) => sharpness(raster, z) / sharpness(f, z)))).toBeGreaterThan(1.8)
    }
    // Geen halo of naad langs de pupilrand (ruis is 0.4%, dus een paar keer de ruis is de ondergrens).
    expect(worstAtPupilEdge(raster)).toBeLessThan(0.035)
    // Alpha is dekkend.
    expect(raster.data[3]).toBe(65535)
  })

  test('vindt een bekende verschuiving, schaal en draaiing terug en voegt daarna goed samen', () => {
    const known: (Known | null)[] = [{ dx: 3.4, dy: -2.2, scale: 1.006, rotation: 0.004 }, null, { dx: -5.3, dy: 4.1, scale: 0.993, rotation: -0.006 }]
    const frames = cleanFrames.map((c, i) => withNoise(known[i] ? transformed(c, known[i] as Known) : c))
    const { raster, frames: info } = focusStackSync(frames)
    console.log(`[stack, met verschuiving/schaal/draaiing]`)
    frames.forEach((f, i) => console.log(`  foto ${i + 1}: ${fmt(f)}`))
    console.log(`  samengevoegd: ${fmt(raster)}`)
    info.forEach((f, i) => {
      const k = known[i] ?? { dx: 0, dy: 0, scale: 1, rotation: 0 }
      const t = f.transform
      console.log(
        `  foto ${i + 1}: gevonden dx ${t.dx.toFixed(3)} dy ${t.dy.toFixed(3)} schaal ${t.scale.toFixed(5)} draaiing ${t.rotation.toFixed(5)} rad (score ${t.score.toFixed(3)}) | ` +
          `werkelijk dx ${k.dx} dy ${k.dy} schaal ${k.scale} draaiing ${k.rotation}`,
      )
      expect(f.used).toBe(true)
      expect(Math.abs(t.dx - k.dx)).toBeLessThan(0.05)
      expect(Math.abs(t.dy - k.dy)).toBeLessThan(0.05)
      expect(Math.abs(t.scale - k.scale)).toBeLessThan(3e-4)
      expect(Math.abs(t.rotation - k.rotation)).toBeLessThan(3e-4)
    })
    // De verschoven foto's zijn twee keer opnieuw bemonsterd (in deze test en bij het
    // uitlijnen); dat kost een beetje scherpte, vandaar de iets ruimere grens.
    for (const z of ZONES) expect(sharpness(raster, z)).toBeGreaterThan(0.8)
    const whole = ZONES[3]
    expect(sharpness(raster, whole)).toBeGreaterThan(Math.max(...frames.map((f) => sharpness(f, whole))) + 0.08)
    expect(psnr(raster)).toBeGreaterThan(Math.max(...frames.map(psnr)) + 6)
    // Zonder uitlijnen gaat het aantoonbaar mis: dat bewijst dat het uitlijnen nodig is en werkt.
    const unaligned = focusStackSync(frames, { align: false }).raster
    console.log(`  zonder uitlijnen: ${fmt(unaligned)}`)
    expect(psnr(raster)).toBeGreaterThan(psnr(unaligned) + 6)
  })

  test('ook een grote verschuiving (het oog bewoog) wordt gevonden', () => {
    const known = { dx: 41.3, dy: -26.6, scale: 1.012, rotation: 0.011 }
    const { frames: info } = focusStackSync([cleanFrames[1], transformed(cleanFrames[2], known)])
    const t = info[1].transform
    console.log(`[grote verschuiving] gevonden dx ${t.dx.toFixed(3)} dy ${t.dy.toFixed(3)} schaal ${t.scale.toFixed(5)} draaiing ${t.rotation.toFixed(5)}`)
    expect(info[1].used).toBe(true)
    expect(Math.abs(t.dx - known.dx)).toBeLessThan(0.1)
    expect(Math.abs(t.dy - known.dy)).toBeLessThan(0.1)
    expect(Math.abs(t.scale - known.scale)).toBeLessThan(5e-4)
    expect(Math.abs(t.rotation - known.rotation)).toBeLessThan(5e-4)
  })

  test('duidelijke meldingen: te weinig foto\'s, verschillende maten, een foto die er niet bij hoort', async () => {
    await expect(focusStack([cleanFrames[0]])).rejects.toThrow(/minstens twee/)
    await expect(focusStack([])).rejects.toBeInstanceOf(StackError)
    const other: Raster = { width: 300, height: 200, data: new Uint16Array(300 * 200 * 4) }
    await expect(focusStack([cleanFrames[0], other])).rejects.toMatchObject({ name: 'StackError', code: 'size', frameIndex: 1 })
    await expect(focusStack([cleanFrames[0], other])).rejects.toThrow(/niet even groot/)

    // Een foto met alleen ruis hoort er niet bij: die wordt overgeslagen.
    const junk: Raster = { width: W, height: H, data: new Uint16Array(W * H * 4) }
    for (let i = 0; i < junk.data.length; i++) junk.data[i] = rnd() * 65535
    const res = focusStackSync([cleanFrames[0], cleanFrames[1], junk])
    expect(res.frames.map((f) => f.used)).toEqual([true, true, false])
    // Blijft er maar een bruikbare foto over, dan volgt een melding.
    expect(() => focusStackSync([cleanFrames[0], junk])).toThrow(/passen niet op elkaar/)
  })

  test('focusStack: voortgang loopt op tot 1, afbreken werkt, foto\'s blijven ongewijzigd', async () => {
    const frames = cleanFrames.map(withNoise)
    const before = frames[0].data.slice(0, 2000)
    const seen: number[] = []
    const res = await focusStackDetailed(frames, { onProgress: (f) => seen.push(f) })
    expect(seen[seen.length - 1]).toBe(1)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
    expect(seen.length).toBeGreaterThan(6)
    expect(Array.from(frames[0].data.subarray(0, 2000))).toEqual(Array.from(before))
    // Zelfde uitkomst als de kale rekenkern.
    const ref = focusStackSync(frames).raster
    expect(Buffer.compare(Buffer.from(res.raster.data.buffer), Buffer.from(ref.data.buffer))).toBe(0)

    const ctrl = new AbortController()
    let calls = 0
    const p = focusStack(frames, {
      signal: ctrl.signal,
      onProgress: () => {
        if (++calls === 3) ctrl.abort()
      },
    })
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('focusStackFrames haalt elke foto een keer op, de middelste eerst', async () => {
    expect(stackOrder(5)).toEqual([2, 0, 1, 3, 4])
    expect(stackOrder(2)).toEqual([0, 1])
    const loaded: number[] = []
    const res = await focusStackFrames(3, async (i) => {
      loaded.push(i)
      return cleanFrames[i]
    })
    expect(loaded).toEqual([1, 0, 2])
    expect(res.frames.length).toBe(3)
    expect(res.frames[1].transform).toMatchObject({ dx: 0, dy: 0, scale: 1, rotation: 0 })
  })
})
