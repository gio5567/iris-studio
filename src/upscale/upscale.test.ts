import { describe, expect, test } from 'vitest'
import type { Raster } from '../core/types'
import { makeSyntheticEye } from '../demo/syntheticIris'
import { estimateNoiseSigma, upscaleRasterSync } from './core'
import { upscaleRaster } from './index'
import { makeLinearToSrgb16, psfDownWeights, resamplePlane, srgb16ToLinearLut } from './resample'

// ---------------------------------------------------------------------------
// Hulpjes
// ---------------------------------------------------------------------------

/** Een "ontwikkelde iris": vierkant, iris in het midden, zachte alpha-rand. Zijde deelbaar door 3. */
function developedIris(size: number, noise: number) {
  const eye = makeSyntheticEye({ width: Math.round(size * 1.5), height: size, seed: 3, noise, reflections: false, eyelids: false })
  const { cx, cy, rx } = eye.truth.iris
  const half = Math.floor(rx * 1.1)
  const S = Math.floor((half * 2) / 3) * 3
  const data = new Uint16Array(S * S * 4)
  const x0 = Math.round(cx) - half
  const y0 = Math.round(cy) - half
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const s = ((y0 + y) * eye.raster.width + x0 + x) * 4
      const d = (y * S + x) * 4
      const dist = Math.hypot(x0 + x - cx, y0 + y - cy) / rx
      const t = Math.min(1, Math.max(0, (1.0 - dist) / 0.03))
      data[d] = eye.raster.data[s]
      data[d + 1] = eye.raster.data[s + 1]
      data[d + 2] = eye.raster.data[s + 2]
      data[d + 3] = Math.round(t * t * (3 - 2 * t) * 65535)
    }
  }
  return {
    raster: { width: S, height: S, data } as Raster,
    pupil: { cx: eye.truth.pupil.cx - x0, cy: eye.truth.pupil.cy - y0, r: eye.truth.pupil.rx },
  }
}

/** Verklein met het gemiddelde over f x f pixels (zoals een sensor met grotere pixels), in lineair licht. */
function downscale(r: Raster, f: number): Raster {
  const lut = srgb16ToLinearLut()
  const enc = makeLinearToSrgb16()
  const w = r.width / f
  const h = r.height / f
  const n = r.width * r.height
  const planes = [0, 1, 2, 3].map(() => new Float32Array(n))
  for (let i = 0; i < n; i++) {
    const a = r.data[i * 4 + 3] / 65535
    for (let c = 0; c < 3; c++) planes[c][i] = lut[r.data[i * 4 + c]] * a
    planes[3][i] = a
  }
  const wx = psfDownWeights({ dstStart: 0, dstCount: w, srcStart: 0, srcCount: r.width, scale: 1 / f }, f, 0)
  const wy = psfDownWeights({ dstStart: 0, dstCount: h, srcStart: 0, srcCount: r.height, scale: 1 / f }, f, 0)
  const out = new Uint16Array(w * h * 4)
  const tmp = new Float32Array(w * r.height)
  const dst = new Float32Array(w * h)
  const alpha = new Float32Array(w * h)
  resamplePlane(planes[3], r.width, r.height, wx, wy, alpha, tmp)
  for (let i = 0; i < w * h; i++) out[i * 4 + 3] = Math.round(Math.min(1, alpha[i]) * 65535)
  for (let c = 0; c < 3; c++) {
    resamplePlane(planes[c], r.width, r.height, wx, wy, dst, tmp)
    for (let i = 0; i < w * h; i++) out[i * 4 + c] = alpha[i] > 1e-4 ? enc(dst[i] / alpha[i]) : 0
  }
  return { width: w, height: h, data: out }
}

function luma(r: Raster, i: number): number {
  return (0.2126 * r.data[i * 4] + 0.7152 * r.data[i * 4 + 1] + 0.0722 * r.data[i * 4 + 2]) / 65535
}

/** PSNR (dB) en scherpte (gemiddelde gradient t.o.v. het origineel; 1 = even scherp), op kleur x alpha. */
function compare(a: Raster, truth: Raster) {
  const n = a.width * a.height
  const la = new Float32Array(n)
  const lb = new Float32Array(n)
  let se = 0
  for (let i = 0; i < n; i++) {
    const aa = a.data[i * 4 + 3] / 65535
    const ab = truth.data[i * 4 + 3] / 65535
    for (let c = 0; c < 3; c++) {
      const d = (a.data[i * 4 + c] / 65535) * aa - (truth.data[i * 4 + c] / 65535) * ab
      se += d * d
    }
    la[i] = luma(a, i) * aa
    lb[i] = luma(truth, i) * ab
  }
  let ga = 0
  let gb = 0
  const W = a.width
  for (let y = 1; y < a.height - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x
      ga += Math.hypot(la[i + 1] - la[i - 1], la[i + W] - la[i - W])
      gb += Math.hypot(lb[i + 1] - lb[i - 1], lb[i + W] - lb[i - W])
    }
  }
  return { psnr: 10 * Math.log10(1 / (se / (n * 3))), sharpness: ga / gb }
}

/** Grootste uitschieter voorbij het plaatselijke bereik (9 x 9) van het origineel, in een band rond de pupilrand. */
function overshootAtPupil(res: Raster, truth: Raster, pupil: { cx: number; cy: number; r: number }): number {
  let worst = 0
  const W = res.width
  for (let y = 4; y < res.height - 4; y++) {
    for (let x = 4; x < W - 4; x++) {
      const d = Math.hypot(x - pupil.cx, y - pupil.cy) / pupil.r
      if (d < 0.8 || d > 1.2) continue
      let mx = 0
      let mn = 1
      for (let yy = -4; yy <= 4; yy++) {
        for (let xx = -4; xx <= 4; xx++) {
          const v = luma(truth, (y + yy) * W + x + xx)
          if (v > mx) mx = v
          if (v < mn) mn = v
        }
      }
      const v = luma(res, y * W + x)
      worst = Math.max(worst, v - mx, mn - v)
    }
  }
  return worst
}

/** Schijf met een vrij harde rand: kleur `inside` binnen, `outside` buiten; alpha naar keuze. */
function disc(size: number, radius: number, inside: number[], outside: number[], alphaDisc: boolean): Raster {
  const data = new Uint16Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - size / 2 + 0.3, y - size / 2 - 0.2)
      const t = Math.min(1, Math.max(0, radius - d + 0.5))
      const i = (y * size + x) * 4
      for (let c = 0; c < 3; c++) data[i + c] = alphaDisc ? inside[c] : outside[c] + (inside[c] - outside[c]) * t
      data[i + 3] = alphaDisc ? Math.round(t * 65535) : 65535
    }
  }
  return { width: size, height: size, data }
}

// ---------------------------------------------------------------------------

describe('opschalen', () => {
  const { raster: truth, pupil } = developedIris(1200, 0)
  const small = downscale(truth, 3)

  test('is scherper en nauwkeuriger dan gewoon bicubisch of Lanczos (3x verkleind en weer terug)', () => {
    const bicubic = compare(upscaleRasterSync(small, truth.width, truth.height, { method: 'bicubic' }), truth)
    const lanczos = compare(upscaleRasterSync(small, truth.width, truth.height, { method: 'lanczos' }), truth)
    const t0 = performance.now()
    const up = upscaleRasterSync(small, truth.width, truth.height)
    const ms = performance.now() - t0
    const detail = compare(up, truth)
    const over = overshootAtPupil(up, truth, pupil)
    console.log(
      `[opschalen ${small.width} -> ${truth.width} px] PSNR: bicubisch ${bicubic.psnr.toFixed(2)} dB, Lanczos ${lanczos.psnr.toFixed(2)} dB, eigen methode ${detail.psnr.toFixed(2)} dB | ` +
        `scherpte (1 = origineel): bicubisch ${bicubic.sharpness.toFixed(3)}, Lanczos ${lanczos.sharpness.toFixed(3)}, eigen methode ${detail.sharpness.toFixed(3)} | ` +
        `uitschieter pupilrand ${(over * 100).toFixed(2)}% | ${ms.toFixed(0)} ms`,
    )
    expect(up.width).toBe(truth.width)
    expect(up.height).toBe(truth.height)
    expect(up.data.length).toBe(truth.width * truth.height * 4)
    expect(detail.psnr).toBeGreaterThan(lanczos.psnr + 0.3)
    expect(detail.psnr).toBeGreaterThan(bicubic.psnr + 0.3)
    expect(detail.sharpness).toBeGreaterThan(lanczos.sharpness + 0.07)
    expect(detail.sharpness).toBeGreaterThan(bicubic.sharpness + 0.07)
    // Niet scherper dan het origineel "verzinnen".
    expect(detail.sharpness).toBeLessThan(1.1)
    // Geen halo langs de pupilrand.
    expect(over).toBeLessThan(0.025)
  })

  test('geen halo of rimpeling langs een harde rand', () => {
    const src = disc(120, 40, [900, 900, 1300], [30000, 36000, 42000], false)
    const up = upscaleRasterSync(src, 480, 480)
    const lanczos = upscaleRasterSync(src, 480, 480, { method: 'lanczos' })
    let overDetail = 0
    let overLanczos = 0
    for (let i = 0; i < 480 * 480; i++) {
      overDetail = Math.max(overDetail, up.data[i * 4 + 1] - 36000, 900 - up.data[i * 4 + 1])
      overLanczos = Math.max(overLanczos, lanczos.data[i * 4 + 1] - 36000, 900 - lanczos.data[i * 4 + 1])
    }
    console.log(`[harde rand] uitschieter: Lanczos ${((overLanczos / 65535) * 100).toFixed(2)}%, eigen methode ${((overDetail / 65535) * 100).toFixed(3)}%`)
    expect(overLanczos).toBeGreaterThan(500) // kale Lanczos rimpelt wel
    expect(overDetail).toBeLessThanOrEqual(2)
    // En de rand is steiler dan bij Lanczos: minder pixels in het overgangsgebied.
    const mid = (r: Raster) => {
      let n = 0
      for (let i = 0; i < 480 * 480; i++) if (r.data[i * 4 + 1] > 6000 && r.data[i * 4 + 1] < 30000) n++
      return n
    }
    expect(mid(up)).toBeLessThan(mid(lanczos))
  })

  test('alpha-rand blijft schoon: geen donkere randjes, geen uitschieters', () => {
    const color = [52000, 30000, 9000]
    const src = disc(100, 36, color, color, true)
    const up = upscaleRasterSync(src, 400, 400)
    let worstColor = 0
    let semi = 0
    for (let i = 0; i < 400 * 400; i++) {
      const a = up.data[i * 4 + 3]
      if (a > 0 && a < 65535) semi++
      for (let c = 0; c < 3; c++) worstColor = Math.max(worstColor, Math.abs(up.data[i * 4 + c] - color[c]))
    }
    console.log(`[alpha-rand] grootste kleurafwijking ${worstColor} van 65535, ${semi} halfdoorzichtige pixels`)
    // De kleur blijft overal gelijk, ook onder (bijna) doorzichtige pixels.
    expect(worstColor).toBeLessThanOrEqual(40)
    expect(semi).toBeGreaterThan(100)
    // Midden dekkend, hoek doorzichtig.
    expect(up.data[(200 * 400 + 200) * 4 + 3]).toBe(65535)
    expect(up.data[3]).toBe(0)
  })

  test('de vergrote alpha van de iris volgt het origineel', () => {
    const up = upscaleRasterSync(small, truth.width, truth.height)
    let worst = 0
    for (let i = 0; i < truth.width * truth.height; i++) worst = Math.max(worst, Math.abs(up.data[i * 4 + 3] - truth.data[i * 4 + 3]))
    expect(worst / 65535).toBeLessThan(0.12)
  })

  test('exacte uitvoermaat, ook bij een scheve factor; tegels sluiten naadloos aan', () => {
    const src = downscale(developedIris(600, 0).raster, 3)
    const W = Math.round(src.width * 3.37)
    const H = Math.round(src.height * 2.6)
    const whole = upscaleRasterSync(src, W, H, { tileSize: 100000 })
    const tiled = upscaleRasterSync(src, W, H, { tileSize: 128 })
    expect(tiled.width).toBe(W)
    expect(tiled.height).toBe(H)
    expect(tiled.data.length).toBe(W * H * 4)
    let worst = 0
    for (let i = 0; i < whole.data.length; i++) worst = Math.max(worst, Math.abs(whole.data[i] - tiled.data[i]))
    console.log(`[tegels] grootste verschil tussen een geheel en in tegels: ${worst} van 65535`)
    expect(worst).toBeLessThanOrEqual(24)
  })

  test('zelfde maat geeft een kopie; verkleinen werkt ook', () => {
    const same = upscaleRasterSync(small, small.width, small.height)
    expect(same.data).not.toBe(small.data)
    expect(Array.from(same.data.subarray(0, 4000))).toEqual(Array.from(small.data.subarray(0, 4000)))
    const smaller = upscaleRasterSync(small, 101, 77)
    expect(smaller.width).toBe(101)
    expect(smaller.height).toBe(77)
    expect(smaller.data[(38 * 101 + 50) * 4 + 3]).toBe(65535)
  })

  test('ruis wordt niet opgeblazen tot korrel', () => {
    // Egaal grijs vlak met ruis.
    const n = 160
    const data = new Uint16Array(n * n * 4)
    let s = 12345
    const rnd = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0
      return s / 4294967296
    }
    for (let i = 0; i < n * n; i++) {
      const v = 30000 + (rnd() + rnd() + rnd() - 1.5) * 2 * 900
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v
      data[i * 4 + 3] = 65535
    }
    const src = { width: n, height: n, data }
    const sigma = estimateNoiseSigma(src)
    expect(sigma * 65535).toBeGreaterThan(600)
    expect(sigma * 65535).toBeLessThan(1200)
    const sd = (r: Raster) => {
      let m = 0
      let q = 0
      const N = r.width * r.height
      for (let i = 0; i < N; i++) m += r.data[i * 4 + 1]
      m /= N
      for (let i = 0; i < N; i++) q += (r.data[i * 4 + 1] - m) ** 2
      return Math.sqrt(q / N)
    }
    const lanczos = sd(upscaleRasterSync(src, n * 3, n * 3, { method: 'lanczos' }))
    const gated = sd(upscaleRasterSync(src, n * 3, n * 3))
    const ungated = sd(upscaleRasterSync(src, n * 3, n * 3, { noiseGate: false }))
    console.log(`[ruis] spreiding na 3x vergroten: Lanczos ${lanczos.toFixed(0)}, eigen methode ${gated.toFixed(0)}, zonder ruisrem ${ungated.toFixed(0)} (bron ${sd(src).toFixed(0)})`)
    expect(gated).toBeLessThan(lanczos * 1.08)
    expect(ungated).toBeGreaterThan(gated)
  })

  test('upscaleRaster: voortgang loopt op tot 1 en afbreken werkt', async () => {
    const src = downscale(developedIris(450, 0).raster, 3)
    const seen: number[] = []
    const up = await upscaleRaster(src, src.width * 4, src.height * 4, { onProgress: (f) => seen.push(f), params: { tileSize: 128 } })
    expect(up.width).toBe(src.width * 4)
    expect(seen.length).toBeGreaterThan(3)
    expect(seen[seen.length - 1]).toBe(1)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
    // Zelfde uitkomst als de kale rekenkern.
    const ref = upscaleRasterSync(src, src.width * 4, src.height * 4, { tileSize: 128 })
    expect(Buffer.compare(Buffer.from(up.data.buffer), Buffer.from(ref.data.buffer))).toBe(0)

    const ctrl = new AbortController()
    let calls = 0
    const p = upscaleRaster(src, src.width * 4, src.height * 4, {
      signal: ctrl.signal,
      params: { tileSize: 64 },
      onProgress: () => {
        if (++calls === 2) ctrl.abort()
      },
    })
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls).toBeLessThan(10)
  })

  test('een andere rekenmethode kan per tegel worden ingeplugd', async () => {
    const src = disc(40, 12, [1000, 1000, 1000], [50000, 50000, 50000], false)
    let tiles = 0
    const up = await upscaleRaster(src, 200, 200, {
      params: { tileSize: 64 },
      backend: (job) => {
        tiles++
        return new Uint16Array(job.tw * job.th * 4).fill(777)
      },
    })
    expect(tiles).toBe(16)
    expect(up.data.every((v) => v === 777)).toBe(true)
  })

  test('weigert onmogelijke maten met een duidelijke melding', async () => {
    await expect(upscaleRaster(small, 0, 100)).rejects.toThrow(/afmetingen/)
    await expect(upscaleRaster(small, 100.5, 100)).rejects.toThrow(/afmetingen/)
  })
})
