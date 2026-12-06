// De rekenkern van het opschalen, als gewone functies (geen worker, geen DOM),
// zodat ze los te testen zijn.
//
// Werkwijze per tegel, in lineair licht en met voorvermenigvuldigde alpha:
//   1. Lanczos-3 vergroting (de basis).
//   2. Iteratieve terugprojectie: het grote beeld wordt met een cameramodel
//      (pixeloppervlak + lichte onscherpte) weer verkleind en met de bron
//      vergeleken; het verschil wordt teruggezet. Zo wordt de vezelstructuur
//      echt scherper, zonder dat er iets verzonnen wordt: verkleind is het
//      resultaat weer gelijk aan de bron.
//   3. Begrenzing na elke stap: elke pixel blijft binnen het bereik van de vier
//      bronpixels eromheen. Daardoor ontstaan er geen lichte of donkere randjes
//      (halo's) langs de pupilrand, irisrand en de uitsnede. Alleen op een echte
//      richel of geul (een vezel) mag de top iets hoger worden dan de bron.
//   4. Ruisrem: waar de bron alleen ruis bevat, blijft het bij de zachte
//      Lanczos-vergroting, zodat ruis geen grove korrel wordt.
//
// ---------------------------------------------------------------------------
// AANSLUITPUNT VOOR EEN GELEERD MODEL (later)
// ---------------------------------------------------------------------------
// Alles buiten `upscaleTile` (tegels plannen met overlap, werkers, voortgang,
// afbreken, samenvoegen, geheugenbeheer) weet niets van de gebruikte methode.
// Een geleerd model (bijvoorbeeld een ONNX-netwerk) hoeft dus alleen een
// `TileBackend` te leveren: een functie die een `TileJob` (een stukje bron
// in RGBA 16-bit sRGB, met overlap rondom) omzet in de RGBA 16-bit pixels van
// de kern van die tegel (job.tw x job.th). Geef die mee als `backend` aan
// `upscaleRasterInline`, of roep hem aan in `upscale.worker.ts` in plaats
// van `upscaleTile`. Een model met een vaste factor (2x of 4x) kan zijn
// uitvoer met `upscaleTile(..., method: 'lanczos')` naar de precieze maat brengen.

import type { Raster } from '../core/types'
import {
  bicubic75,
  catmullRom,
  kernelWeights,
  lanczosWeights,
  makeLinearToSrgb16,
  psfDownWeights,
  resamplePlane,
  srgb16ToLinearLut,
  triangle,
  type Weights,
} from './resample'

export interface UpscaleParams {
  /** 'detail' = de volledige methode; de andere twee zijn kale vergrotingen (ter vergelijking). */
  method: 'detail' | 'lanczos' | 'bicubic'
  /** Aantal stappen terugprojectie. */
  iterations: number
  /** Onscherpte van lens en sensor, in bronpixels (gausskromme, sigma). */
  psfSigma: number
  /** Hoeveel hoger dan de bron een vezeltop mag worden (als deel van de tophoogte). */
  peakHeadroom: number
  /** Ruisrem aan of uit. */
  noiseGate: boolean
  /** Zijde van de kern van een tegel, in uitvoerpixels. */
  tileSize: number
}

export const DEFAULT_UPSCALE_PARAMS: UpscaleParams = {
  method: 'detail',
  iterations: 3,
  psfSigma: 0.2,
  peakHeadroom: 0.3,
  noiseGate: true,
  tileSize: 768,
}

/** Een stuk werk: een tegel van de uitvoer met het bijbehorende stukje bron. */
export interface TileJob {
  /** RGBA 16-bit sRGB, pw x ph, het bronstukje met overlap. */
  patch: Uint16Array
  pw: number
  ph: number
  /** Linkerbovenhoek van het bronstukje in de bron. */
  px: number
  py: number
  srcW: number
  srcH: number
  outW: number
  outH: number
  /** De kern van de tegel in de uitvoer (dit wordt teruggegeven). */
  tx: number
  ty: number
  tw: number
  th: number
  /** Het uitvoergebied dat wordt uitgerekend (kern plus overlap). */
  ox0: number
  oy0: number
  ox1: number
  oy1: number
  /** Geschatte ruis in de bron (sRGB-gecodeerd, 0..1). 0 = geen ruisrem. */
  noiseSigma: number
  params: UpscaleParams
}

export type TileBackend = (job: TileJob) => Uint16Array | Promise<Uint16Array>

export type TilePlan = Omit<TileJob, 'patch' | 'noiseSigma' | 'params'>

export function resolveParams(p?: Partial<UpscaleParams>): UpscaleParams {
  return { ...DEFAULT_UPSCALE_PARAMS, ...p }
}

/** Verdeel de uitvoer in tegels en bepaal per tegel welk stukje bron nodig is. */
export function planTiles(srcW: number, srcH: number, outW: number, outH: number, params: UpscaleParams): TilePlan[] {
  const sx = outW / srcW
  const sy = outH / srcH
  const iters = params.method === 'detail' ? params.iterations : 0
  const haloSrc = iters > 0 ? 8 + 2 * iters : 0
  const hx = Math.ceil(haloSrc * Math.max(1, sx))
  const hy = Math.ceil(haloSrc * Math.max(1, sy))
  const padX = Math.ceil(3 * Math.max(1, 1 / sx)) + 2
  const padY = Math.ceil(3 * Math.max(1, 1 / sy)) + 2
  const T = Math.max(64, Math.floor(params.tileSize))
  const plans: TilePlan[] = []
  for (let ty = 0; ty < outH; ty += T) {
    const th = Math.min(T, outH - ty)
    const oy0 = Math.max(0, ty - hy)
    const oy1 = Math.min(outH, ty + th + hy)
    const py = Math.max(0, Math.floor(oy0 / sy) - padY)
    const py1 = Math.min(srcH, Math.ceil(oy1 / sy) + padY)
    for (let tx = 0; tx < outW; tx += T) {
      const tw = Math.min(T, outW - tx)
      const ox0 = Math.max(0, tx - hx)
      const ox1 = Math.min(outW, tx + tw + hx)
      const px = Math.max(0, Math.floor(ox0 / sx) - padX)
      const px1 = Math.min(srcW, Math.ceil(ox1 / sx) + padX)
      plans.push({ pw: px1 - px, ph: py1 - py, px, py, srcW, srcH, outW, outH, tx, ty, tw, th, ox0, oy0, ox1, oy1 })
    }
  }
  return plans
}

/** Kopieer het bronstukje van een tegel. */
export function extractPatch(src: Raster, plan: TilePlan): Uint16Array {
  const { px, py, pw, ph } = plan
  const patch = new Uint16Array(pw * ph * 4)
  for (let y = 0; y < ph; y++) {
    const s = ((py + y) * src.width + px) * 4
    patch.set(src.data.subarray(s, s + pw * 4), y * pw * 4)
  }
  return patch
}

/** Zet de pixels van een tegel op hun plek in de uitvoer. */
export function blitTile(out: Uint16Array, outW: number, plan: Pick<TilePlan, 'tx' | 'ty' | 'tw' | 'th'>, tile: Uint16Array): void {
  const { tx, ty, tw, th } = plan
  for (let y = 0; y < th; y++) {
    out.set(tile.subarray(y * tw * 4, (y + 1) * tw * 4), ((ty + y) * outW + tx) * 4)
  }
}

// ---------------------------------------------------------------------------
// Ruis schatten
// ---------------------------------------------------------------------------

/**
 * Schat de ruis in de bron (standaardafwijking, sRGB-gecodeerd 0..1).
 * Per blokje wordt een filter gebruikt dat vlakken en verlopen wegstreept
 * (Immerkaer); de rustigste blokjes bepalen de uitkomst. 0 = niet te bepalen.
 */
export function estimateNoiseSigma(src: Raster): number {
  const { width: w, height: h, data } = src
  const B = 16
  if (w < B + 2 || h < B + 2) return 0
  const stepBlocks = Math.max(1, Math.round(Math.sqrt((w * h) / (B * B) / 20000)))
  const vals: number[] = []
  const luma = new Float32Array((B + 2) * (B + 2))
  const S = B + 2
  for (let by = 1; by + B + 1 < h; by += B * stepBlocks) {
    for (let bx = 1; bx + B + 1 < w; bx += B * stepBlocks) {
      let opaque = true
      for (let y = 0; y < S && opaque; y++) {
        let i = ((by - 1 + y) * w + bx - 1) * 4
        for (let x = 0; x < S; x++, i += 4) {
          if (data[i + 3] !== 65535) {
            opaque = false
            break
          }
          luma[y * S + x] = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 65535
        }
      }
      if (!opaque) continue
      let ss = 0
      for (let y = 1; y <= B; y++) {
        for (let x = 1; x <= B; x++) {
          const k = y * S + x
          const r =
            4 * luma[k] -
            2 * (luma[k - 1] + luma[k + 1] + luma[k - S] + luma[k + S]) +
            (luma[k - S - 1] + luma[k - S + 1] + luma[k + S - 1] + luma[k + S + 1])
          ss += r * r
        }
      }
      const v = ss / (36 * B * B)
      if (v > 1e-11) vals.push(v)
    }
  }
  if (vals.length < 12) return 0
  vals.sort((a, b) => a - b)
  return Math.sqrt(vals[Math.floor(vals.length * 0.2)])
}

// ---------------------------------------------------------------------------
// Een tegel
// ---------------------------------------------------------------------------

function box5(src: Float32Array, w: number, h: number, dst: Float32Array, tmp: Float32Array) {
  for (let y = 0; y < h; y++) {
    const r = y * w
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let d = -2; d <= 2; d++) {
        const xx = x + d
        s += src[r + (xx < 0 ? 0 : xx >= w ? w - 1 : xx)]
      }
      tmp[r + x] = s
    }
  }
  for (let y = 0; y < h; y++) {
    const r = y * w
    for (let x = 0; x < w; x++) dst[r + x] = 0
    for (let d = -2; d <= 2; d++) {
      const yy = y + d
      const rr = (yy < 0 ? 0 : yy >= h ? h - 1 : yy) * w
      for (let x = 0; x < w; x++) dst[r + x] += tmp[rr + x]
    }
    for (let x = 0; x < w; x++) dst[r + x] /= 25
  }
}

/** Nearest-neighbour vulling (voor volledig doorzichtige tegels en als kleur onder alpha 0). */
function nearestIndex(o: number, scale: number, lo: number, n: number): number {
  const i = Math.floor((o + 0.5) / scale) - lo
  return i < 0 ? 0 : i >= n ? n - 1 : i
}

/** De klassieke methode voor een tegel. Geeft RGBA 16-bit sRGB terug, job.tw x job.th. */
export function upscaleTile(job: TileJob): Uint16Array {
  const { patch, pw, ph, px, py, srcW, srcH, outW, outH, tx, ty, tw, th, ox0, oy0, ox1, oy1, params } = job
  const sx = outW / srcW
  const sy = outH / srcH
  const ow = ox1 - ox0
  const oh = oy1 - oy0
  const L = pw * ph
  const Hn = ow * oh
  const out = new Uint16Array(tw * th * 4)

  const nearX = new Int32Array(tw)
  const nearY = new Int32Array(th)
  for (let x = 0; x < tw; x++) nearX[x] = nearestIndex(tx + x, sx, px, pw)
  for (let y = 0; y < th; y++) nearY[y] = nearestIndex(ty + y, sy, py, ph)

  // --- bron naar lineair, voorvermenigvuldigd ---
  let allOpaque = true
  let allClear = true
  for (let i = 3; i < L * 4; i += 4) {
    const a = patch[i]
    if (a !== 65535) allOpaque = false
    if (a !== 0) allClear = false
  }
  if (allClear) {
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const s = (nearY[y] * pw + nearX[x]) * 4
        const d = (y * tw + x) * 4
        out[d] = patch[s]
        out[d + 1] = patch[s + 1]
        out[d + 2] = patch[s + 2]
      }
    }
    return out
  }
  const lut = srgb16ToLinearLut()
  const nCh = allOpaque ? 3 : 4
  const srcPlanes: Float32Array[] = []
  for (let c = 0; c < nCh; c++) srcPlanes.push(new Float32Array(L))
  for (let i = 0, j = 0; i < L; i++, j += 4) {
    const a = allOpaque ? 1 : patch[j + 3] / 65535
    srcPlanes[0][i] = lut[patch[j]] * a
    srcPlanes[1][i] = lut[patch[j + 1]] * a
    srcPlanes[2][i] = lut[patch[j + 2]] * a
    if (!allOpaque) srcPlanes[3][i] = a
  }

  // --- gewichtstabellen ---
  const specUpX = { dstStart: ox0, dstCount: ow, srcStart: px, srcCount: pw, scale: sx }
  const specUpY = { dstStart: oy0, dstCount: oh, srcStart: py, srcCount: ph, scale: sy }
  const plain = params.method !== 'detail'
  let baseX: Weights
  let baseY: Weights
  if (params.method === 'bicubic') {
    baseX = kernelWeights(specUpX, bicubic75, 2)
    baseY = kernelWeights(specUpY, bicubic75, 2)
  } else {
    baseX = lanczosWeights(specUpX)
    baseY = lanczosWeights(specUpY)
  }
  // Terugprojectie heeft alleen zin bij echt vergroten.
  const iters = !plain && sx > 1.05 && sy > 1.05 ? params.iterations : 0

  const est = new Float32Array(Hn)
  const tmp = new Float32Array(Math.max(ow * ph, pw * oh))
  const corePlanes: Float32Array[] = []

  let dnX: Weights | null = null
  let dnY: Weights | null = null
  let bpX: Weights | null = null
  let bpY: Weights | null = null
  let gate: Float32Array | null = null
  let base: Float32Array | null = null
  let upd: Float32Array | null = null
  let sim: Float32Array | null = null
  let lvx0 = 0
  let lvx1 = pw
  let lvy0 = 0
  let lvy1 = ph
  if (iters > 0) {
    dnX = psfDownWeights({ dstStart: px, dstCount: pw, srcStart: ox0, srcCount: ow, scale: 1 / sx }, sx, params.psfSigma)
    dnY = psfDownWeights({ dstStart: py, dstCount: ph, srcStart: oy0, srcCount: oh, scale: 1 / sy }, sy, params.psfSigma)
    bpX = kernelWeights(specUpX, catmullRom, 2)
    bpY = kernelWeights(specUpY, catmullRom, 2)
    base = new Float32Array(Hn)
    upd = new Float32Array(Hn)
    sim = new Float32Array(L)
    // Bronpixels waarvan het "voetafdruk" niet helemaal in het uitgerekende
    // gebied valt, doen niet mee (hun verschil zou onzin zijn). Dat speelt
    // alleen in de overlap, die toch wordt weggegooid.
    const mX = 3 * params.psfSigma * sx + 0.5
    const mY = 3 * params.psfSigma * sy + 0.5
    lvx0 = ox0 === 0 ? 0 : Math.ceil((ox0 + mX) / sx) - px
    lvx1 = ox1 === outW ? pw : Math.floor((ox1 - mX) / sx) - px
    lvy0 = oy0 === 0 ? 0 : Math.ceil((oy0 + mY) / sy) - py
    lvy1 = oy1 === outH ? ph : Math.floor((oy1 - mY) / sy) - py

    if (params.noiseGate && job.noiseSigma > 0) {
      const luma = new Float32Array(L)
      const sq = new Float32Array(L)
      for (let i = 0, j = 0; i < L; i++, j += 4) {
        const v = ((0.2126 * patch[j] + 0.7152 * patch[j + 1] + 0.0722 * patch[j + 2]) / 65535) * (patch[j + 3] / 65535)
        luma[i] = v
        sq[i] = v * v
      }
      const mean = new Float32Array(L)
      const mean2 = new Float32Array(L)
      const t5 = new Float32Array(L)
      box5(luma, pw, ph, mean, t5)
      box5(sq, pw, ph, mean2, t5)
      const g0 = 1.3 * job.noiseSigma
      const g1 = 3.0 * job.noiseSigma
      for (let i = 0; i < L; i++) {
        const sd = Math.sqrt(Math.max(0, mean2[i] - mean[i] * mean[i]))
        const t = sd <= g0 ? 0 : sd >= g1 ? 1 : (sd - g0) / (g1 - g0)
        luma[i] = t * t * (3 - 2 * t)
      }
      gate = new Float32Array(Hn)
      resamplePlane(luma, pw, ph, kernelWeights(specUpX, triangle, 1), kernelWeights(specUpY, triangle, 1), gate, tmp)
    }
  }

  // --- begrenzing: de vier bronpixels rond elke uitvoerpixel ---
  const fx0 = new Int32Array(ow)
  const fx1 = new Int32Array(ow)
  const fy0 = new Int32Array(oh)
  const fy1 = new Int32Array(oh)
  for (let X = 0; X < ow; X++) {
    const c = (ox0 + X + 0.5) / sx - 0.5 - px
    const i = Math.min(pw - 1, Math.max(0, Math.floor(c)))
    fx0[X] = i
    fx1[X] = Math.min(pw - 1, i + 1)
  }
  for (let Y = 0; Y < oh; Y++) {
    const c = (oy0 + Y + 0.5) / sy - 0.5 - py
    const i = Math.min(ph - 1, Math.max(0, Math.floor(c)))
    fy0[Y] = i
    fy1[Y] = Math.min(ph - 1, i + 1)
  }
  const vhi = plain ? null : new Float32Array(L)
  const vlo = plain ? null : new Float32Array(L)
  const lo = plain ? null : new Float32Array(Hn)
  const hi = plain ? null : new Float32Array(Hn)
  const k = params.peakHeadroom
  const cx = tx - ox0
  const cy = ty - oy0

  for (let c = 0; c < nCh; c++) {
    const src = srcPlanes[c]
    resamplePlane(src, pw, ph, baseX, baseY, est, tmp)

    if (!plain && vhi && vlo && lo && hi) {
      // Richels en geulen in de bron: daar mag de top iets verder doorlopen.
      for (let y = 0; y < ph; y++) {
        const ym = (y > 0 ? y - 1 : y) * pw
        const yp = (y < ph - 1 ? y + 1 : y) * pw
        const yc = y * pw
        for (let x = 0; x < pw; x++) {
          const xm = x > 0 ? x - 1 : x
          const xp = x < pw - 1 ? x + 1 : x
          const v = src[yc + x]
          let rHi = 0
          let rLo = 0
          for (let d = 0; d < 4; d++) {
            const a = d === 0 ? src[yc + xm] : d === 1 ? src[ym + x] : d === 2 ? src[ym + xm] : src[ym + xp]
            const b = d === 0 ? src[yc + xp] : d === 1 ? src[yp + x] : d === 2 ? src[yp + xp] : src[yp + xm]
            const up = Math.min(v - a, v - b)
            const dn = Math.min(a - v, b - v)
            if (up > rHi) rHi = up
            if (dn > rLo) rLo = dn
          }
          vhi[yc + x] = v + k * rHi
          vlo[yc + x] = Math.max(0, v - k * rLo)
        }
      }
      for (let Y = 0; Y < oh; Y++) {
        const r0 = fy0[Y] * pw
        const r1 = fy1[Y] * pw
        const o = Y * ow
        for (let X = 0; X < ow; X++) {
          const a0 = r0 + fx0[X]
          const a1 = r0 + fx1[X]
          const b0 = r1 + fx0[X]
          const b1 = r1 + fx1[X]
          let mx = vhi[a0]
          if (vhi[a1] > mx) mx = vhi[a1]
          if (vhi[b0] > mx) mx = vhi[b0]
          if (vhi[b1] > mx) mx = vhi[b1]
          let mn = vlo[a0]
          if (vlo[a1] < mn) mn = vlo[a1]
          if (vlo[b0] < mn) mn = vlo[b0]
          if (vlo[b1] < mn) mn = vlo[b1]
          hi[o + X] = mx
          lo[o + X] = mn
          const v = est[o + X]
          est[o + X] = v < mn ? mn : v > mx ? mx : v
        }
      }
      if (iters > 0 && base && upd && sim && dnX && dnY && bpX && bpY) {
        base.set(est)
        for (let it = 0; it < iters; it++) {
          resamplePlane(est, ow, oh, dnX, dnY, sim, tmp)
          for (let y = 0; y < ph; y++) {
            const inY = y >= lvy0 && y < lvy1
            const r = y * pw
            for (let x = 0; x < pw; x++) {
              sim[r + x] = inY && x >= lvx0 && x < lvx1 ? src[r + x] - sim[r + x] : 0
            }
          }
          resamplePlane(sim, pw, ph, bpX, bpY, upd, tmp)
          for (let i = 0; i < Hn; i++) {
            const v = est[i] + upd[i]
            est[i] = v < lo[i] ? lo[i] : v > hi[i] ? hi[i] : v
          }
        }
        if (gate) {
          for (let i = 0; i < Hn; i++) est[i] = base[i] + gate[i] * (est[i] - base[i])
        }
      }
    }

    const core = new Float32Array(tw * th)
    for (let y = 0; y < th; y++) {
      const s = (cy + y) * ow + cx
      core.set(est.subarray(s, s + tw), y * tw)
    }
    corePlanes.push(core)
  }

  // --- terug naar 16-bit sRGB, niet-voorvermenigvuldigd ---
  const enc = makeLinearToSrgb16()
  const A_LO = 1 / 2048
  const A_HI = 1 / 64
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const i = y * tw + x
      const d = i * 4
      let a = allOpaque ? 1 : corePlanes[3][i]
      if (a < 0) a = 0
      else if (a > 1) a = 1
      if (a >= A_HI) {
        const inv = 1 / a
        const r = corePlanes[0][i] * inv
        const g = corePlanes[1][i] * inv
        const b = corePlanes[2][i] * inv
        out[d] = enc(r)
        out[d + 1] = enc(g)
        out[d + 2] = enc(b)
      } else {
        // Vrijwel doorzichtig: de kleur is hier niet betrouwbaar te berekenen.
        // Neem (geleidelijk) de kleur van de dichtstbijzijnde bronpixel, zodat
        // er geen donkere randjes ontstaan als het beeld later wordt gemengd.
        const s = (nearY[y] * pw + nearX[x]) * 4
        if (a <= A_LO) {
          out[d] = patch[s]
          out[d + 1] = patch[s + 1]
          out[d + 2] = patch[s + 2]
        } else {
          const t = (a - A_LO) / (A_HI - A_LO)
          const inv = 1 / a
          out[d] = patch[s] + (enc(corePlanes[0][i] * inv) - patch[s]) * t
          out[d + 1] = patch[s + 1] + (enc(corePlanes[1][i] * inv) - patch[s + 1]) * t
          out[d + 2] = patch[s + 2] + (enc(corePlanes[2][i] * inv) - patch[s + 2]) * t
        }
      }
      out[d + 3] = (a * 65535 + 0.5) | 0
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Het hele beeld, zonder worker
// ---------------------------------------------------------------------------

export function checkUpscaleSize(src: Raster, width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('De gevraagde afmetingen voor het vergroten kloppen niet.')
  }
  if (src.width < 1 || src.height < 1 || src.data.length < src.width * src.height * 4) {
    throw new Error('De afbeelding die vergroot moet worden is leeg of beschadigd.')
  }
  if (width * height > 400_000_000) {
    throw new Error('Dit formaat is te groot om te vergroten. Kies een kleiner printformaat of een lagere dpi.')
  }
}

export function allocOutput(width: number, height: number): Uint16Array {
  try {
    return new Uint16Array(width * height * 4)
  } catch {
    throw new Error('Er is te weinig geheugen om zo groot te vergroten. Sluit andere programma\'s of kies een kleiner printformaat.')
  }
}

/** Alles in een keer op de huidige thread (voor tests en als er geen worker is). */
export function upscaleRasterSync(src: Raster, width: number, height: number, params?: Partial<UpscaleParams>, onProgress?: (f: number) => void): Raster {
  checkUpscaleSize(src, width, height)
  const p = resolveParams(params)
  if (width === src.width && height === src.height) return { width, height, data: src.data.slice(0, width * height * 4) }
  const noiseSigma = p.method === 'detail' && p.noiseGate ? estimateNoiseSigma(src) : 0
  const out = allocOutput(width, height)
  const plans = planTiles(src.width, src.height, width, height, p)
  for (let i = 0; i < plans.length; i++) {
    const tile = upscaleTile({ ...plans[i], patch: extractPatch(src, plans[i]), noiseSigma, params: p })
    blitTile(out, width, plans[i], tile)
    onProgress?.((i + 1) / plans.length)
  }
  return { width, height, data: out }
}
