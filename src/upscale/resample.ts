// Bouwstenen voor het opschalen: gewichtstabellen, scheidbaar herbemonsteren
// van een vlak met drijvende-kommagetallen, en de sRGB-omrekening.
// Alles hier is puur rekenwerk zonder browser-API's (ook bruikbaar in een worker en in tests).

/**
 * Gewichtstabel voor een richting: uitvoerpixel k is de gewogen som van
 * `taps` opeenvolgende bronpixels vanaf `start[k]` (lokale index in het bronvlak).
 */
export interface Weights {
  n: number
  taps: number
  start: Int32Array
  w: Float32Array
}

export interface WeightSpec {
  /** Eerste uitvoerindex (globaal) en aantal. */
  dstStart: number
  dstCount: number
  /** Het bronvlak beslaat de globale bronindexen [srcStart, srcStart + srcCount). */
  srcStart: number
  srcCount: number
  /** uitvoer / bron (groter dan 1 = vergroten). */
  scale: number
}

/**
 * Maak een gewichtstabel. Het midden van uitvoerpixel X ligt in broncoordinaten op
 * c = (X + 0.5) / scale - 0.5. `weightAt(d)` geeft het gewicht van de bronpixel op
 * afstand d = i - c (in bronpixels); `support` is de afstand waarbuiten het nul is.
 * Bronpixels buiten het vlak tellen mee als herhaling van de randpixel.
 */
export function makeWeights(spec: WeightSpec, weightAt: (d: number) => number, support: number): Weights {
  const { dstStart, dstCount, srcStart, srcCount, scale } = spec
  const taps = Math.max(1, Math.min(srcCount, Math.floor(2 * support) + 1))
  const start = new Int32Array(dstCount)
  const w = new Float32Array(dstCount * taps)
  const lo = srcStart
  const hi = srcStart + srcCount - 1
  const tmp = new Float64Array(taps)
  for (let k = 0; k < dstCount; k++) {
    const c = (dstStart + k + 0.5) / scale - 0.5
    const first = Math.ceil(c - support)
    const last = Math.floor(c + support)
    let s0 = first < lo ? lo : first > hi ? hi : first
    if (s0 + taps - 1 > hi) s0 = Math.max(lo, hi - taps + 1)
    tmp.fill(0)
    let sum = 0
    for (let i = first; i <= last; i++) {
      const wv = weightAt(i - c)
      if (wv === 0) continue
      let j = (i < lo ? lo : i > hi ? hi : i) - s0
      if (j < 0) j = 0
      else if (j >= taps) j = taps - 1
      tmp[j] += wv
      sum += wv
    }
    if (sum === 0) {
      // Geen enkele bronpixel binnen bereik: neem de dichtstbijzijnde.
      const near = Math.round(c)
      const j = (near < lo ? lo : near > hi ? hi : near) - s0
      tmp[Math.min(taps - 1, Math.max(0, j))] = 1
      sum = 1
    }
    start[k] = s0 - srcStart
    const inv = 1 / sum
    for (let t = 0; t < taps; t++) w[k * taps + t] = tmp[t] * inv
  }
  return { n: dstCount, taps, start, w }
}

// ---------------------------------------------------------------------------
// Kernen
// ---------------------------------------------------------------------------

export function lanczos3(x: number): number {
  if (x === 0) return 1
  if (x <= -3 || x >= 3) return 0
  const px = Math.PI * x
  return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px)
}

export function triangle(x: number): number {
  const a = Math.abs(x)
  return a >= 1 ? 0 : 1 - a
}

/** Catmull-Rom (bicubisch, a = -0.5). */
export function catmullRom(x: number): number {
  const a = Math.abs(x)
  if (a >= 2) return 0
  if (a < 1) return 1.5 * a * a * a - 2.5 * a * a + 1
  return -0.5 * a * a * a + 2.5 * a * a - 4 * a + 2
}

/** Klassiek bicubisch (a = -0.75, zoals in veel fotoprogramma's). */
export function bicubic75(x: number): number {
  const a = Math.abs(x)
  if (a >= 2) return 0
  if (a < 1) return 1.25 * a * a * a - 2.25 * a * a + 1
  return -0.75 * a * a * a + 3.75 * a * a - 6 * a + 3
}

function erf(x: number): number {
  const s = x < 0 ? -1 : 1
  const a = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * a)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a)
  return s * y
}

/**
 * Primitieve van "blokje van breedte 1, vervaagd met een gausskromme (sigma)".
 * Dit is het model van een camerapixel: het pixeloppervlak plus de onscherpte
 * van lens en sensorfilter. Eenheid: pixels van het kleine beeld.
 */
export function pixelPsfIntegral(sigma: number): (t: number) => number {
  if (sigma < 1e-3) return (t) => (t < -0.5 ? -0.5 : t > 0.5 ? 0.5 : t)
  const A = (z: number) => z * 0.5 * (1 + erf(z / Math.SQRT2)) + Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI)
  return (t) => sigma * (A((t + 0.5) / sigma) - A((t - 0.5) / sigma))
}

/** Lanczos-tabel voor vergroten of verkleinen (bij verkleinen wordt de kern breder). */
export function lanczosWeights(spec: WeightSpec): Weights {
  const f = Math.max(1, 1 / spec.scale)
  return makeWeights(spec, (d) => lanczos3(d / f), 3 * f)
}

export function kernelWeights(spec: WeightSpec, kernel: (x: number) => number, support: number): Weights {
  const f = Math.max(1, 1 / spec.scale)
  return makeWeights(spec, (d) => kernel(d / f), support * f)
}

/**
 * Tabel voor het cameramodel: van het grote beeld terug naar het kleine.
 * `factor` = grote pixels per kleine pixel (in `spec` is scale = 1 / factor).
 */
export function psfDownWeights(spec: WeightSpec, factor: number, sigma: number): Weights {
  const H = pixelPsfIntegral(sigma)
  const support = (0.5 + 3 * sigma) * factor + 0.5
  return makeWeights(spec, (d) => H((d + 0.5) / factor) - H((d - 0.5) / factor), support)
}

// ---------------------------------------------------------------------------
// Scheidbaar herbemonsteren
// ---------------------------------------------------------------------------

/**
 * src (sw x sh) -> dst (wx.n x wy.n). `tmp` moet minstens wx.n * sh groot zijn.
 */
export function resamplePlane(src: Float32Array, sw: number, sh: number, wx: Weights, wy: Weights, dst: Float32Array, tmp: Float32Array): void {
  const dw = wx.n
  const dh = wy.n
  const tx = wx.taps
  const ty = wy.taps
  const xs = wx.start
  const xw = wx.w
  // horizontaal
  for (let y = 0; y < sh; y++) {
    const row = y * sw
    const out = y * dw
    for (let X = 0; X < dw; X++) {
      const s = row + xs[X]
      const k = X * tx
      let acc = 0
      for (let t = 0; t < tx; t++) acc += xw[k + t] * src[s + t]
      tmp[out + X] = acc
    }
  }
  // verticaal
  const ys = wy.start
  const yw = wy.w
  for (let Y = 0; Y < dh; Y++) {
    const out = Y * dw
    const s = ys[Y]
    const k = Y * ty
    for (let X = 0; X < dw; X++) dst[out + X] = 0
    for (let t = 0; t < ty; t++) {
      const wv = yw[k + t]
      if (wv === 0) continue
      const row = (s + t) * dw
      for (let X = 0; X < dw; X++) dst[out + X] += wv * tmp[row + X]
    }
  }
}

// ---------------------------------------------------------------------------
// sRGB
// ---------------------------------------------------------------------------

let toLinearLut: Float32Array | null = null

/** Tabel: 16-bit sRGB-waarde -> lineair licht 0..1. */
export function srgb16ToLinearLut(): Float32Array {
  if (toLinearLut) return toLinearLut
  const lut = new Float32Array(65536)
  for (let i = 0; i < 65536; i++) {
    const v = i / 65535
    lut[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  toLinearLut = lut
  return lut
}

const ENC_N = 16384
let encodeLut: Float32Array | null = null

function getEncodeLut(): Float32Array {
  if (encodeLut) return encodeLut
  // Tabel over t = wortel(lineair): daarmee is de fout ook vlak bij zwart verwaarloosbaar.
  const lut = new Float32Array(ENC_N + 2)
  for (let i = 0; i < ENC_N + 2; i++) {
    const t = Math.min(1, i / ENC_N)
    const lin = t * t
    const s = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055
    lut[i] = s * 65535
  }
  encodeLut = lut
  return lut
}

/** Maakt een functie: lineair licht 0..1 -> 16-bit sRGB-waarde (afgerond, begrensd). */
export function makeLinearToSrgb16(): (lin: number) => number {
  const lut = getEncodeLut()
  return (lin: number) => {
    if (!(lin > 0)) return 0
    if (lin >= 1) return 65535
    const f = Math.sqrt(lin) * ENC_N
    const i = f | 0
    const a = lut[i]
    return (a + (lut[i + 1] - a) * (f - i) + 0.5) | 0
  }
}
