// De rekenkern van focus stacking, als gewone klasse (geen worker, geen DOM).
//
// De foto's worden een voor een aangeboden. Per foto:
//   1. uitlijnen op de eerste foto (de referentie): zie align.ts;
//   2. scherptekaart maken: hoeveel fijne tekening zit er rond elke plek
//      (energie van een Laplace-filter, daarna ruim uitgesmeerd zodat de keuze
//      geleidelijk verloopt en er geen naden of halo's ontstaan);
//   3. meteen samenvoegen met het resultaat tot nu toe: elke plek krijgt een
//      gewicht (scherpte tot een hoge macht), zodat de scherpste foto vrijwel
//      alles bepaalt, maar de overgang tussen foto's zacht blijft.
//
// Geheugen: er wordt nooit meer vastgehouden dan het resultaat (16-bit), een
// uitgelijnde kopie van de foto die aan de beurt is, en een paar kleine kaarten
// op lage resolutie. Het aantal foto's maakt daarvoor niet uit. Voor 12 MP is
// dat ongeveer 2 x 98 MB plus de foto zelf.

import type { Raster } from '../core/types'
import { buildPyramid, estimateTransform, IDENTITY_TRANSFORM, warpRaster, type Level, type StackTransform } from './align'

export interface StackParams {
  /** Foto's eerst op elkaar leggen (verschuiving, schaal, draaiing). */
  align: boolean
  /** Hoe streng de scherpste foto wordt gekozen (hoger = hardere keuze). */
  sharpnessPower: number
  /** Over hoeveel pixels de keuze wordt uitgesmeerd; 0 = automatisch naar de beeldgrootte. */
  smoothRadius: number
  /** Onder deze score past een foto niet bij de referentie en wordt hij overgeslagen. */
  minScore: number
}

export const DEFAULT_STACK_PARAMS: StackParams = { align: true, sharpnessPower: 6, smoothRadius: 0, minScore: 0.5 }

/** Fout met een melding in gewoon Nederlands, bedoeld om aan de gebruiker te tonen. */
export class StackError extends Error {
  code: 'size' | 'count' | 'empty' | 'mismatch'
  /** Volgnummer (vanaf 0) van de foto waar het om gaat, als dat van toepassing is. */
  frameIndex?: number
  constructor(code: StackError['code'], message: string, frameIndex?: number) {
    super(message)
    this.name = 'StackError'
    this.code = code
    this.frameIndex = frameIndex
  }
}

export interface FrameResult {
  /** false = de foto paste niet bij de referentie en is niet gebruikt. */
  used: boolean
  transform: StackTransform
}

function gaussKernel(sigma: number): Float64Array {
  const r = Math.max(1, Math.ceil(sigma * 3))
  const k = new Float64Array(2 * r + 1)
  let s = 0
  for (let i = -r; i <= r; i++) {
    k[i + r] = Math.exp((-0.5 * i * i) / (sigma * sigma))
    s += k[i + r]
  }
  for (let i = 0; i < k.length; i++) k[i] /= s
  return k
}

function blur(src: Float64Array, w: number, h: number, sigma: number): Float64Array {
  const k = gaussKernel(sigma)
  const r = (k.length - 1) / 2
  const tmp = new Float64Array(w * h)
  const dst = new Float64Array(w * h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let i = -r; i <= r; i++) {
        const xx = x + i
        s += k[i + r] * src[row + (xx < 0 ? 0 : xx >= w ? w - 1 : xx)]
      }
      tmp[row + x] = s
    }
  }
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let i = -r; i <= r; i++) {
      const yy = y + i
      const rr = (yy < 0 ? 0 : yy >= h ? h - 1 : yy) * w
      const kv = k[i + r]
      for (let x = 0; x < w; x++) dst[row + x] += kv * tmp[rr + x]
    }
  }
  return dst
}

export class FocusStacker {
  readonly width: number
  readonly height: number
  readonly params: StackParams
  private out: Uint16Array | null = null
  private aligned: Uint16Array | null = null
  private refPyramid: Level[] | null = null
  /** Cellen van ds x ds pixels voor de scherptekaart. */
  private readonly ds: number
  private readonly lw: number
  private readonly lh: number
  private readonly sigma: number
  private weightSum: Float64Array
  private noiseFloor = 0
  private energyScale = 1
  private count = 0

  constructor(width: number, height: number, params?: Partial<StackParams>) {
    if (!(width >= 16 && height >= 16)) throw new StackError('empty', 'De foto is te klein of leeg om samen te voegen.')
    this.width = width
    this.height = height
    this.params = { ...DEFAULT_STACK_PARAMS, ...params }
    const m = Math.max(width, height)
    this.ds = m >= 2000 ? 4 : m >= 800 ? 2 : 1
    this.lw = Math.ceil(width / this.ds)
    this.lh = Math.ceil(height / this.ds)
    const radius = this.params.smoothRadius > 0 ? this.params.smoothRadius : Math.max(6, 0.004 * Math.hypot(width, height))
    this.sigma = Math.max(1, radius / this.ds)
    this.weightSum = new Float64Array(this.lw * this.lh)
  }

  /** Aantal foto's dat tot nu toe in het resultaat zit. */
  get framesUsed(): number {
    return this.count
  }

  /**
   * Voeg een foto toe. De eerste is de referentie waar de rest op wordt gelegd.
   * De meegegeven foto wordt niet gewijzigd en na afloop niet vastgehouden.
   */
  addFrame(frame: Raster, onProgress?: (f: number) => void): FrameResult {
    const { width: W, height: H } = this
    if (frame.width !== W || frame.height !== H) {
      throw new StackError('size', `De foto's zijn niet even groot (${W} x ${H} en ${frame.width} x ${frame.height}). Kies foto's die met dezelfde camera en instellingen zijn gemaakt.`)
    }
    if (frame.data.length < W * H * 4) throw new StackError('empty', 'Een van de foto\'s is leeg of beschadigd.')
    const first = this.out === null
    let transform: StackTransform = { ...IDENTITY_TRANSFORM }
    let pixels = frame.data

    if (first) {
      if (this.params.align) this.refPyramid = buildPyramid(frame)
      onProgress?.(0.3)
    } else if (this.params.align && this.refPyramid) {
      const pyr = buildPyramid(frame)
      onProgress?.(0.08)
      transform = estimateTransform(this.refPyramid, pyr, W, H, (f) => onProgress?.(0.08 + 0.27 * f))
      if (transform.score < this.params.minScore) {
        onProgress?.(1)
        return { used: false, transform }
      }
      const tiny = Math.abs(transform.dx) < 0.02 && Math.abs(transform.dy) < 0.02 && Math.abs(transform.scale - 1) * Math.max(W, H) < 0.04 && Math.abs(transform.rotation) * Math.max(W, H) < 0.04
      if (!tiny) {
        if (!this.aligned) this.aligned = new Uint16Array(W * H * 4)
        warpRaster(frame, transform, this.aligned, (f) => onProgress?.(0.35 + 0.3 * f))
        pixels = this.aligned
      }
    }
    onProgress?.(0.65)

    const weight = this.focusWeights(pixels, transform, first)
    onProgress?.(0.85)

    if (first) {
      this.out = pixels.slice(0, W * H * 4)
      for (let i = 3; i < this.out.length; i += 4) this.out[i] = 65535
      this.weightSum.set(weight)
    } else {
      this.merge(pixels, weight)
    }
    this.count++
    onProgress?.(1)
    return { used: true, transform }
  }

  /** Het samengevoegde beeld. Daarna is de stacker leeg. */
  finish(): Raster {
    if (!this.out) throw new StackError('count', 'Er zijn geen foto\'s om samen te voegen.')
    const data = this.out
    this.out = null
    this.aligned = null
    this.refPyramid = null
    return { width: this.width, height: this.height, data }
  }

  /** Gewicht per cel: (scherpte boven de ruisvloer) tot de macht sharpnessPower; 0 waar de foto het beeld niet dekt. */
  private focusWeights(px: Uint16Array, t: StackTransform, first: boolean): Float64Array {
    const { width: W, height: H, ds, lw, lh } = this
    const energy = new Float64Array(lw * lh)
    const STRIP = 64
    const luma = new Float32Array(W * (STRIP + 4))
    const soft = new Float32Array(W * (STRIP + 4))
    for (let y0 = 0; y0 < H; y0 += STRIP) {
      const y1 = Math.min(H, y0 + STRIP)
      const rows = y1 - y0 + 4
      // helderheid van rij y0-2 .. y1+1 (randen herhaald)
      for (let r = 0; r < rows; r++) {
        const yy = Math.min(H - 1, Math.max(0, y0 - 2 + r))
        let i = yy * W * 4
        const o = r * W
        for (let x = 0; x < W; x++, i += 4) luma[o + x] = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 65535
      }
      // lichte vervaging (1-2-1 in beide richtingen): maakt de meting minder gevoelig voor ruis
      for (let r = 1; r < rows - 1; r++) {
        const o = r * W
        for (let x = 0; x < W; x++) {
          const xm = x > 0 ? x - 1 : 0
          const xp = x < W - 1 ? x + 1 : W - 1
          soft[o + x] =
            (luma[o - W + xm] + 2 * luma[o - W + x] + luma[o - W + xp] + 2 * (luma[o + xm] + 2 * luma[o + x] + luma[o + xp]) + luma[o + W + xm] + 2 * luma[o + W + x] + luma[o + W + xp]) / 16
        }
      }
      // Laplace-filter, kwadraat, optellen per cel
      for (let y = y0; y < y1; y++) {
        const o = (y - y0 + 2) * W
        const cell = Math.floor(y / ds) * lw
        for (let x = 0; x < W; x++) {
          const xm = x > 0 ? x - 1 : 0
          const xp = x < W - 1 ? x + 1 : W - 1
          const l = 4 * soft[o + x] - soft[o + xm] - soft[o + xp] - soft[o - W + x] - soft[o + W + x]
          energy[cell + ((x / ds) | 0)] += l * l
        }
      }
    }
    for (let cy = 0; cy < lh; cy++) {
      const ny = Math.min(H, (cy + 1) * ds) - cy * ds
      for (let cx = 0; cx < lw; cx++) {
        const nx = Math.min(W, (cx + 1) * ds) - cx * ds
        energy[cy * lw + cx] /= nx * ny
      }
    }
    const smooth = blur(energy, lw, lh, this.sigma)

    if (first) {
      // Ruisvloer en schaal uit de referentie: zo zijn de gewichten van alle foto's vergelijkbaar.
      const sample: number[] = []
      const stepS = Math.max(1, Math.floor(smooth.length / 50000))
      for (let i = 0; i < smooth.length; i += stepS) sample.push(smooth[i])
      sample.sort((a, b) => a - b)
      const p5 = sample[Math.floor(sample.length * 0.05)]
      const p99 = sample[Math.floor(sample.length * 0.99)]
      this.noiseFloor = p5
      this.energyScale = Math.max(p5, 1e-3 * p99, 1e-12)
    }
    const power = this.params.sharpnessPower
    const weight = new Float64Array(lw * lh)
    for (let i = 0; i < weight.length; i++) {
      const f = Math.min(1e6, Math.max(0, smooth[i] - this.noiseFloor) / this.energyScale + 0.1)
      weight[i] = Math.pow(f, power)
    }

    if (!first && (t.dx !== 0 || t.dy !== 0 || t.scale !== 1 || t.rotation !== 0)) {
      // Cellen waar de uitgelijnde foto buiten zijn eigen beeld valt, doen niet mee.
      const a = t.scale * Math.cos(t.rotation)
      const b = t.scale * Math.sin(t.rotation)
      const cxr = W / 2
      const cyr = H / 2
      const inside = (x: number, y: number) => {
        const u = cxr + a * (x - cxr) - b * (y - cyr) + t.dx
        const v = cyr + b * (x - cxr) + a * (y - cyr) + t.dy
        return u >= 2.5 && v >= 2.5 && u <= W - 2.5 && v <= H - 2.5
      }
      const valid = new Uint8Array(lw * lh)
      for (let cy = 0; cy < lh; cy++) {
        for (let cx = 0; cx < lw; cx++) {
          const x0 = cx * ds
          const y0 = cy * ds
          const x1 = Math.min(W, x0 + ds)
          const y1 = Math.min(H, y0 + ds)
          valid[cy * lw + cx] = inside(x0, y0) && inside(x1, y0) && inside(x0, y1) && inside(x1, y1) ? 1 : 0
        }
      }
      for (let cy = 0; cy < lh; cy++) {
        for (let cx = 0; cx < lw; cx++) {
          let ok = true
          for (let yy = Math.max(0, cy - 1); yy <= Math.min(lh - 1, cy + 1) && ok; yy++) {
            for (let xx = Math.max(0, cx - 1); xx <= Math.min(lw - 1, cx + 1); xx++) {
              if (!valid[yy * lw + xx]) {
                ok = false
                break
              }
            }
          }
          if (!ok) weight[cy * lw + cx] = 0
        }
      }
    }
    return weight
  }

  /** Lopend gewogen gemiddelde: resultaat += (foto - resultaat) * w / (W + w). */
  private merge(px: Uint16Array, weight: Float64Array): void {
    const { width: W, height: H, ds, lw, lh, weightSum } = this
    const out = this.out as Uint16Array
    // Horizontale interpolatie van cel naar pixel, vooraf uitgerekend.
    const ix = new Int32Array(W)
    const fx = new Float32Array(W)
    for (let x = 0; x < W; x++) {
      const u = Math.min(lw - 1, Math.max(0, (x + 0.5) / ds - 0.5))
      const i = Math.min(lw - 2 < 0 ? 0 : lw - 2, Math.floor(u))
      ix[x] = i
      fx[x] = lw > 1 ? u - i : 0
    }
    const rowNew = new Float64Array(lw + 1)
    const rowSum = new Float64Array(lw + 1)
    for (let y = 0; y < H; y++) {
      const v = Math.min(lh - 1, Math.max(0, (y + 0.5) / ds - 0.5))
      const iy = Math.min(lh - 2 < 0 ? 0 : lh - 2, Math.floor(v))
      const fy = lh > 1 ? v - iy : 0
      const r0 = iy * lw
      const r1 = Math.min(lh - 1, iy + 1) * lw
      for (let c = 0; c < lw; c++) {
        rowNew[c] = weight[r0 + c] + (weight[r1 + c] - weight[r0 + c]) * fy
        rowSum[c] = weightSum[r0 + c] + (weightSum[r1 + c] - weightSum[r0 + c]) * fy
      }
      rowNew[lw] = rowNew[lw - 1]
      rowSum[lw] = rowSum[lw - 1]
      let o = y * W * 4
      for (let x = 0; x < W; x++, o += 4) {
        const i = ix[x]
        const f = fx[x]
        const wn = rowNew[i] + (rowNew[i + 1] - rowNew[i]) * f
        if (wn <= 0) continue
        const ws = rowSum[i] + (rowSum[i + 1] - rowSum[i]) * f
        const k = wn / (ws + wn)
        if (k < 1e-5) continue
        out[o] = out[o] + (px[o] - out[o]) * k + 0.5
        out[o + 1] = out[o + 1] + (px[o + 1] - out[o + 1]) * k + 0.5
        out[o + 2] = out[o + 2] + (px[o + 2] - out[o + 2]) * k + 0.5
      }
    }
    for (let i = 0; i < weightSum.length; i++) weightSum[i] += weight[i]
  }
}

export interface StackResult {
  raster: Raster
  /** Per aangeboden foto (in de aangeboden volgorde) de gevonden ligging en of hij is gebruikt. */
  frames: FrameResult[]
}

/** Alles in een keer op de huidige thread (voor tests en als er geen worker is). */
export function focusStackSync(rasters: Raster[], params?: Partial<StackParams>, onProgress?: (f: number) => void): StackResult {
  // De middelste foto eerst: die wordt de referentie.
  const mid = Math.floor((rasters.length - 1) / 2)
  const order = [mid, ...rasters.map((_, i) => i).filter((i) => i !== mid)]
  if (rasters.length < 2) throw new StackError('count', 'Kies minstens twee foto\'s van hetzelfde oog om samen te voegen.')
  const stacker = new FocusStacker(rasters[0].width, rasters[0].height, params)
  const frames: FrameResult[] = new Array(rasters.length)
  for (let k = 0; k < order.length; k++) {
    const i = order[k]
    try {
      frames[i] = stacker.addFrame(rasters[i], (f) => onProgress?.((k + f) / rasters.length))
    } catch (err) {
      if (err instanceof StackError) err.frameIndex = i
      throw err
    }
  }
  if (stacker.framesUsed < 2) throw new StackError('mismatch', MISMATCH_MESSAGE)
  return { raster: stacker.finish(), frames }
}

export const MISMATCH_MESSAGE =
  'De foto\'s passen niet op elkaar. Kies foto\'s van hetzelfde oog die vlak na elkaar zijn gemaakt, waarbij alleen de scherpstelling iets is veranderd.'
