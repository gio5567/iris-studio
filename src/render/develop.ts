// Rekenwerk van de weergave dat los staat van WebGL (en dus te testen is).

import { ellipseDistance, ellipseRadius, hexToRgb, srgbToLinear } from '../core/geometry'
import { assets } from '../core/assets'
import { defaultAdjustments } from '../core/store'
import type { Adjustments, Background, Ellipse, GradientStop, IrisGeometry, IrisItem, Mask, Raster } from '../core/types'
import type { Rect } from './glutil'

/** Versterking per kleurkanaal voor Warmte en Tint (-100..100), met behoud van helderheid. */
export function whiteBalanceGains(temperature: number, tint: number): [number, number, number] {
  const t = temperature / 100
  const ti = tint / 100
  let r = 2 ** (0.4 * t + 0.1 * ti)
  let g = 2 ** (-0.3 * ti)
  let b = 2 ** (-0.4 * t + 0.1 * ti)
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b
  r /= l
  g /= l
  b /= l
  return [r, g, b]
}

/** Het deel van de foto dat nodig is om de iris te tonen, afgerond op een raster van 32 px. */
export function irisRegion(e: Ellipse, photoW: number, photoH: number, pad = 24): Rect {
  const c = Math.cos(e.rotation)
  const s = Math.sin(e.rotation)
  const ex = Math.hypot(e.rx * c, e.ry * s) + pad
  const ey = Math.hypot(e.rx * s, e.ry * c) + pad
  const x0 = Math.max(0, Math.floor((e.cx - ex) / 32) * 32)
  const y0 = Math.max(0, Math.floor((e.cy - ey) / 32) * 32)
  const x1 = Math.min(photoW, Math.ceil((e.cx + ex) / 32) * 32)
  const y1 = Math.min(photoH, Math.ceil((e.cy + ey) / 32) * 32)
  const r = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
  // Scheelt het weinig, reken dan gewoon de hele foto uit.
  if (r.w * r.h > photoW * photoH * 0.8 || r.w === 0 || r.h === 0) return { x: 0, y: 0, w: photoW, h: photoH }
  return r
}

/** Zijde in pixels van de ontwikkelde iris op eigen resolutie. */
export function nativeDevelopedSize(e: Ellipse, margin: number): number {
  return Math.max(16, Math.round(2 * margin * ellipseRadius(e)))
}

/**
 * Maakt van de uitgelezen ring (256 x RGBA, a = hoeveel iris er bij die hoek
 * zichtbaar is) een gesloten kleurenring: gaten (ooglid) worden opgevuld
 * vanuit de buren en het geheel wordt licht gladgestreken.
 */
export function finishRing(raw: Float32Array): { ring: Float32Array; avg: [number, number, number] } {
  const n = raw.length / 4
  const out = new Float32Array(n * 4)
  const valid: number[] = []
  for (let i = 0; i < n; i++) if (raw[i * 4 + 3] > 0.25) valid.push(i)
  if (valid.length === 0) {
    for (let i = 0; i < n; i++) out.set([0.25, 0.25, 0.25, 1], i * 4)
    return { ring: out, avg: [0.25, 0.25, 0.25] }
  }
  const avg: [number, number, number] = [0, 0, 0]
  for (const i of valid) for (let k = 0; k < 3; k++) avg[k] += raw[i * 4 + k] / valid.length
  const filled = new Float32Array(n * 3)
  let vi = 0
  for (let i = 0; i < n; i++) {
    while (vi < valid.length && valid[vi] < i) vi++
    const next = valid[vi % valid.length]
    const prev = valid[(vi - 1 + valid.length) % valid.length]
    if (next === i) {
      for (let k = 0; k < 3; k++) filled[i * 3 + k] = raw[i * 4 + k]
      continue
    }
    const dn = (next - i + n) % n
    const dp = (i - prev + n) % n
    const t = dp / Math.max(1, dp + dn)
    for (let k = 0; k < 3; k++) filled[i * 3 + k] = raw[prev * 4 + k] * (1 - t) + raw[next * 4 + k] * t
  }
  const R = 3
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      let s = 0
      for (let d = -R; d <= R; d++) s += filled[((i + d + n) % n) * 3 + k]
      out[i * 4 + k] = s / (2 * R + 1)
    }
    out[i * 4 + 3] = 1
  }
  return { ring: out, avg }
}

/** Kleurstops voor de shader: gesorteerd, hoogstens 8, als [r, g, b, pos] (sRGB-gecodeerd). */
export function packStops(stops: GradientStop[]): { data: Float32Array; count: number } {
  const sorted = [...stops].sort((a, b) => a.pos - b.pos).slice(0, 8)
  if (sorted.length === 0) sorted.push({ pos: 0, color: '#000000' })
  const data = new Float32Array(32)
  sorted.forEach((s, i) => {
    const [r, g, b] = hexToRgb(s.color)
    data.set([r, g, b, Math.min(1, Math.max(0, s.pos))], i * 4)
  })
  return { data, count: sorted.length }
}

/** Waar een achtergrondafbeelding op het doek komt (scene-eenheden). */
export function backgroundImageRect(fit: Background['imageFit'], imgW: number, imgH: number, sceneW: number, sceneH: number): Rect {
  const sx = sceneW / imgW
  const sy = sceneH / imgH
  const scale = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy)
  const w = imgW * scale
  const h = imgH * scale
  return { x: (sceneW - w) / 2, y: (sceneH - h) / 2, w, h }
}

/** '#rrggbb' naar lineair RGB. */
export function hexToLinear(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex)
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)]
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]
}

// ---------------------------------------------------------------------------
// De iris meten (voor "Licht gelijkmaken" en "Automatisch verbeteren")
// ---------------------------------------------------------------------------

let linLut: Float32Array | null = null
function lut(): Float32Array {
  if (!linLut) {
    linLut = new Float32Array(65536)
    for (let i = 0; i < 65536; i++) linLut[i] = srgbToLinear(i / 65535)
  }
  return linLut
}

/** Wat er naast de foto zelf nodig is om te weten welke pixels bij de iris horen. */
export interface IrisSampleSource {
  /** Automatisch masker (255 = verborgen), bestrijkt de hele foto. */
  mask?: Mask
  /** Herstelstukjes (reflectie weggehaald), in volgorde. */
  patches?: { raster: Raster; x: number; y: number; width: number; height: number }[]
}

/** Verzamelt masker en herstelstukjes van een iris uit de assets. */
export function irisSampleSource(iris: Pick<IrisItem, 'geometry' | 'healPatches'>): IrisSampleSource {
  const src: IrisSampleSource = { patches: [] }
  if (iris.geometry.autoMaskId) src.mask = assets.getMask(iris.geometry.autoMaskId)
  for (const hp of iris.healPatches ?? []) {
    const raster = assets.getRaster(hp.assetId)
    if (raster) src.patches!.push({ raster, x: hp.x, y: hp.y, width: hp.width, height: hp.height })
  }
  return src
}

/** Is dit punt door het masker of een penseelstreek verborgen? */
function hiddenAt(g: IrisGeometry, src: IrisSampleSource | undefined, x: number, y: number, pw: number, ph: number): boolean {
  let hidden = false
  const m = src?.mask
  if (m) {
    const mx = Math.min(m.width - 1, Math.max(0, Math.floor((x / pw) * m.width)))
    const my = Math.min(m.height - 1, Math.max(0, Math.floor((y / ph) * m.height)))
    hidden = m.data[my * m.width + mx] > 127
  }
  for (const st of g.maskStrokes) {
    const want = st.mode === 'add'
    if (hidden === want) continue
    const r2 = (st.size / 2) ** 2
    const p = st.points
    const n = p.length >> 1
    for (let i = 0; i < Math.max(1, n - 1); i++) {
      const ax = p[i * 2]
      const ay = p[i * 2 + 1]
      const bx = n === 1 ? ax : p[i * 2 + 2]
      const by = n === 1 ? ay : p[i * 2 + 3]
      const dx = bx - ax
      const dy = by - ay
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / Math.max(1e-6, dx * dx + dy * dy)))
      const ex = x - ax - dx * t
      const ey = y - ay - dy * t
      if (ex * ex + ey * ey <= r2) {
        hidden = want
        break
      }
    }
  }
  return hidden
}

/** De iris bemonsterd op een poolraster: hoek x straal (in irisstralen). */
export interface IrisSamples {
  nA: number
  nR: number
  /** Straal van de binnenste en buitenste rand van het raster, in irisstralen. */
  r0: number
  r1: number
  /** Lineair RGB per cel (index: (hoek * nR + straal) * 3). */
  rgb: Float32Array
  /** 1 = deze cel is iris (geen pupil, masker, ooglid of uitgebeten reflectie). */
  valid: Uint8Array
}

/**
 * Bemonstert de iris op een poolraster. Elke cel is het gemiddelde van een
 * handvol pixels, zodat ruis en losse vezels de meting niet bepalen.
 */
export function sampleIris(raster: Raster, g: IrisGeometry, src?: IrisSampleSource, nA = 120, nR = 28): IrisSamples {
  const L = lut()
  const e = g.iris
  const r0 = 0.12
  const r1 = 0.95
  const rgb = new Float32Array(nA * nR * 3)
  const valid = new Uint8Array(nA * nR)
  const cr = Math.cos(e.rotation)
  const sr = Math.sin(e.rotation)
  const d = raster.data
  const W = raster.width
  const H = raster.height
  const T = 4
  const patches = src?.patches ?? []
  for (let a = 0; a < nA; a++) {
    for (let j = 0; j < nR; j++) {
      let sr_ = 0
      let sg = 0
      let sb = 0
      let n = 0
      let clipped = 0
      for (let ta = 0; ta < T; ta++) {
        const th = ((a + (ta + 0.5) / T) / nA) * 2 * Math.PI
        const ct = Math.cos(th)
        const st = Math.sin(th)
        for (let tr = 0; tr < T; tr++) {
          const r = r0 + ((j + (tr + 0.5) / T) / nR) * (r1 - r0)
          const lx = r * ct * e.rx
          const ly = r * st * e.ry
          const x = e.cx + lx * cr - ly * sr
          const y = e.cy + lx * sr + ly * cr
          const xi = Math.round(x)
          const yi = Math.round(y)
          if (xi < 0 || yi < 0 || xi >= W || yi >= H) continue
          if (ellipseDistance(g.pupil, x, y) < 1.12) continue
          let R = d[(yi * W + xi) * 4]
          let G = d[(yi * W + xi) * 4 + 1]
          let B = d[(yi * W + xi) * 4 + 2]
          for (let k = patches.length - 1; k >= 0; k--) {
            const p = patches[k]
            if (x < p.x || y < p.y || x >= p.x + p.width || y >= p.y + p.height) continue
            const px = Math.min(p.raster.width - 1, Math.floor(((x - p.x) / p.width) * p.raster.width))
            const py = Math.min(p.raster.height - 1, Math.floor(((y - p.y) / p.height) * p.raster.height))
            const o = (py * p.raster.width + px) * 4
            if (p.raster.data[o + 3] > 32767) {
              R = p.raster.data[o]
              G = p.raster.data[o + 1]
              B = p.raster.data[o + 2]
              break
            }
          }
          if (Math.max(R, G, B) > 63500) clipped++
          sr_ += L[R]
          sg += L[G]
          sb += L[B]
          n++
        }
      }
      const i = a * nR + j
      if (n >= T * T * 0.6 && clipped <= 2) {
        const rc = r0 + ((j + 0.5) / nR) * (r1 - r0)
        const th = ((a + 0.5) / nA) * 2 * Math.PI
        const lx = rc * Math.cos(th) * e.rx
        const ly = rc * Math.sin(th) * e.ry
        if (!hiddenAt(g, src, e.cx + lx * cr - ly * sr, e.cy + lx * sr + ly * cr, W, H)) {
          valid[i] = 1
          rgb[i * 3] = sr_ / n
          rgb[i * 3 + 1] = sg / n
          rgb[i * 3 + 2] = sb / n
        }
      }
    }
  }
  return { nA, nR, r0, r1, rgb, valid }
}

function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((p, q) => p - q)
  return percentile(s, 0.5)
}

/** Het lichtverloop over de iris, per cel van het poolraster. */
export interface EvenField {
  /** Versterking in stops (log2) bij sterkte 100, per cel. */
  gain: Float32Array
  /** Cellen die meetellen bij het meten (geldig en geen reflectie). */
  use: Uint8Array
  /** Helderheid (log2) per cel min het gemiddelde verloop van binnen naar buiten. */
  detail: Float32Array
  /** Wat er na het gelijkmaken aan tekening overblijft (log2), per cel. */
  resid: Float32Array
  /** 1 = normaal belichte iris; 0 = zo diep in de schaduw dat gelijkmaken het niet meer redt. */
  lit: Uint8Array
  /** Hoe ongelijk het licht is: verschil in stops tussen de lichte en de donkere kant. */
  spread: number
}

/**
 * Schat het grove lichtverloop over de iris: de schaduw van het ooglid, of
 * licht dat van een kant komt. Het natuurlijke verloop van pupil naar rand
 * (de kleurzones) wordt er eerst afgehaald en blijft dus staan; daarna wordt
 * alleen het heel geleidelijke verschil tussen de kanten bewaard, zodat de
 * vezels zelf niet worden vlakgetrokken. Kijkt alleen naar de iris zelf.
 */
export function evenLightField(s: IrisSamples): EvenField {
  const { nA, nR } = s
  const N = nA * nR
  const logY = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    const y = 0.2126 * s.rgb[i * 3] + 0.7152 * s.rgb[i * 3 + 1] + 0.0722 * s.rgb[i * 3 + 2]
    logY[i] = Math.log2(Math.max(y, 1e-4))
  }
  // Mediaan per straal: het natuurlijke verloop van binnen naar buiten.
  const prof = new Float32Array(nR).fill(NaN)
  for (let j = 0; j < nR; j++) {
    const v: number[] = []
    for (let a = 0; a < nA; a++) if (s.valid[a * nR + j]) v.push(logY[a * nR + j])
    if (v.length >= nA * 0.12) prof[j] = median(v)
  }
  for (let j = 0; j < nR; j++) {
    if (!Number.isNaN(prof[j])) continue
    let best = NaN
    for (let k = 1; k < nR && Number.isNaN(best); k++) {
      if (j - k >= 0 && !Number.isNaN(prof[j - k])) best = prof[j - k]
      else if (j + k < nR && !Number.isNaN(prof[j + k])) best = prof[j + k]
    }
    prof[j] = Number.isNaN(best) ? 0 : best
  }
  // Een beetje gladstrijken, zodat een smalle ring niet als "verloop" telt.
  const profS = new Float32Array(nR)
  for (let j = 0; j < nR; j++) profS[j] = (prof[Math.max(0, j - 1)] + 2 * prof[j] + prof[Math.min(nR - 1, j + 1)]) / 4

  const detail = new Float32Array(N)
  const use = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    detail[i] = logY[i] - profS[i % nR]
    // Veel lichter dan de rest op die straal: een reflectie, telt niet mee.
    use[i] = s.valid[i] && detail[i] < 0.9 ? 1 : 0
  }

  // Breed gladstrijken (alleen over geldige cellen), eerst langs de hoek, dan langs de straal.
  const sigA = (18 / 360) * nA
  const sigR = (0.16 / (s.r1 - s.r0)) * nR
  const ka = Math.ceil(sigA * 2.5)
  const kr = Math.ceil(sigR * 2.5)
  const num = new Float32Array(N)
  const den = new Float32Array(N)
  for (let a = 0; a < nA; a++) {
    for (let j = 0; j < nR; j++) {
      let sn = 0
      let sd = 0
      for (let k = -ka; k <= ka; k++) {
        const i = ((a + k + nA) % nA) * nR + j
        if (!use[i]) continue
        const w = Math.exp((-k * k) / (2 * sigA * sigA))
        sn += w * detail[i]
        sd += w
      }
      num[a * nR + j] = sn
      den[a * nR + j] = sd
    }
  }
  const gain = new Float32Array(N)
  for (let a = 0; a < nA; a++) {
    for (let j = 0; j < nR; j++) {
      let sn = 0
      let sd = 0
      for (let k = -kr; k <= kr; k++) {
        const jj = j + k
        if (jj < 0 || jj >= nR) continue
        const w = Math.exp((-k * k) / (2 * sigR * sigR))
        sn += w * num[a * nR + jj]
        sd += w * den[a * nR + jj]
      }
      gain[a * nR + j] = sd > 1e-3 ? -sn / sd : 0
    }
  }
  // Rond de eigen mediaan van de iris: wat gemiddeld is, blijft zoals het was.
  const g: number[] = []
  for (let i = 0; i < N; i++) if (use[i]) g.push(gain[i])
  g.sort((p, q) => p - q)
  const mid = percentile(g, 0.5)
  const spread = g.length > 20 ? percentile(g, 0.92) - percentile(g, 0.08) : 0
  // Niet onbeperkt ophalen: in diepe schaduw zit vooral ruis.
  const resid = new Float32Array(N)
  const lit = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    const raw = gain[i] - mid
    resid[i] = detail[i] + gain[i]
    lit[i] = use[i] && raw < EVEN_MAX_UP + 0.4 ? 1 : 0
    gain[i] = Math.min(EVEN_MAX_UP, Math.max(-EVEN_MAX_DOWN, raw))
  }
  return { gain, use, detail, resid, lit, spread }
}

const EVEN_MAX_UP = 2.0
const EVEN_MAX_DOWN = 1.2

/** Zijde van de texture met het lichtverloop. Die bestrijkt EVEN_SPAN irisstralen vanaf het midden. */
export const EVEN_TEX = 64
export const EVEN_SPAN = 1.1

/** Zet het lichtverloop om naar een vierkant raster (in het stelsel van de irisellips) voor de shader. */
export function rasterizeEvenField(s: IrisSamples, f: EvenField, size = EVEN_TEX): Float32Array {
  const out = new Float32Array(size * size)
  const { nA, nR } = s
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const lx = (((x + 0.5) / size) * 2 - 1) * EVEN_SPAN
      const ly = (((y + 0.5) / size) * 2 - 1) * EVEN_SPAN
      const r = Math.hypot(lx, ly)
      let fa = (Math.atan2(ly, lx) / (2 * Math.PI)) * nA - 0.5
      fa = ((fa % nA) + nA) % nA
      const fr = Math.min(nR - 1, Math.max(0, ((r - s.r0) / (s.r1 - s.r0)) * nR - 0.5))
      const a0 = Math.floor(fa)
      const a1 = (a0 + 1) % nA
      const j0 = Math.floor(fr)
      const j1 = Math.min(nR - 1, j0 + 1)
      const ta = fa - a0
      const tr = fr - j0
      const g = f.gain
      out[y * size + x] =
        (g[a0 * nR + j0] * (1 - ta) + g[a1 * nR + j0] * ta) * (1 - tr) + (g[a0 * nR + j1] * (1 - ta) + g[a1 * nR + j1] * ta) * tr
    }
  }
  return out
}

// --- Kleur (Oklab) -----------------------------------------------------------

export function linearToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b))
  const m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b))
  const s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b))
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

export function oklabToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

/** Hoe sterk Levendigheid een kleur met kleurkracht `c` (Oklab) versterkt: fletse kleuren het meest. */
export function vibranceWeight(c: number): number {
  return 1 / (1 + (c / VIBRANCE_KNEE) ** 2)
}
export const VIBRANCE_KNEE = 0.09
export const VIBRANCE_GAIN = 2.5

/**
 * Maakt van de kleurenring van de iris lichtkleuren voor de effecten: zelfde
 * tint, maar duidelijk gekleurd en even helder. Een grijzige iris zou anders
 * alleen wit licht geven dat alles uitwast.
 */
export function ringLightColors(ring: Float32Array): { ring: Float32Array; avg: [number, number, number] } {
  const n = ring.length / 4
  const out = new Float32Array(ring.length)
  const avg: [number, number, number] = [0, 0, 0]
  const CMAX = 0.14
  for (let i = 0; i < n; i++) {
    const [, a, b] = linearToOklab(ring[i * 4], ring[i * 4 + 1], ring[i * 4 + 2])
    const c = Math.hypot(a, b)
    const c2 = CMAX * (1 - Math.exp((-c * 3.2) / CMAX))
    const k = c > 1e-5 ? c2 / c : 0
    let [r, g, bl] = oklabToLinear(0.72, a * k, b * k)
    r = Math.max(0, r)
    g = Math.max(0, g)
    bl = Math.max(0, bl)
    out.set([r, g, bl, 1], i * 4)
    avg[0] += r / n
    avg[1] += g / n
    avg[2] += bl / n
  }
  return { ring: out, avg }
}

// --- Toonkromme (gelijk aan rc_tone in shaders.ts) ---------------------------

export const TONE_KNEE = 0.8
export const TONE_PIVOT = 0.45

export function contrastPower(contrast: number): number {
  return 2 ** ((contrast / 100) * 0.9)
}

/** Helderheid (lineair, na belichting) door de toonkromme: zachte schouder en S-kromme voor contrast. */
export function toneCurve(y: number, contrast: number): number {
  y = Math.max(0, y)
  if (y > TONE_KNEE) y = TONE_KNEE + (1 - TONE_KNEE) * (1 - Math.exp(-(y - TONE_KNEE) / (1 - TONE_KNEE)))
  const k = contrastPower(contrast)
  let e = y ** (1 / 2.2)
  e = e < TONE_PIVOT ? TONE_PIVOT * (e / TONE_PIVOT) ** k : 1 - (1 - TONE_PIVOT) * ((1 - e) / (1 - TONE_PIVOT)) ** k
  return e ** 2.2
}

// --- Ruis en scherpte meten --------------------------------------------------

export interface NoiseStats {
  /** Geschatte korrel (standaardafwijking in sRGB-waarden 0..1). */
  noise: number
  /** Verhouding fijn detail / iets grover detail: laag bij een onscherpe foto. */
  fineRatio: number
  blocks: number
}

/**
 * Meet de korrel in de iris. In veel kleine blokjes wordt gekeken hoeveel de
 * pixels van hun buren afwijken; de rustigste blokjes bevatten vrijwel alleen
 * ruis. Dat gebeurt ook op halve resolutie, omdat ruis in een vergrote of
 * sterk gecomprimeerde JPEG grover is dan een pixel.
 */
export function measureNoise(raster: Raster, g: IrisGeometry, src?: IrisSampleSource): NoiseStats {
  const e = g.iris
  const R = Math.max(e.rx, e.ry)
  const W = raster.width
  const H = raster.height
  const d = raster.data
  const B = 9
  const GRID = 30
  const s1: number[] = []
  const s2: number[] = []
  const buf = new Float32Array(B * B)
  const lum = (x: number, y: number) => {
    const o = (y * W + x) * 4
    return (0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2]) / 65535
  }
  const lap = (): number => {
    let s = 0
    for (let y = 1; y < B - 1; y++) {
      for (let x = 1; x < B - 1; x++) {
        const i = y * B + x
        s += Math.abs(
          4 * buf[i] - 2 * (buf[i - 1] + buf[i + 1] + buf[i - B] + buf[i + B]) + buf[i - B - 1] + buf[i - B + 1] + buf[i + B - 1] + buf[i + B + 1],
        )
      }
    }
    return (Math.sqrt(Math.PI / 2) / (6 * (B - 2) * (B - 2))) * s
  }
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const cx = Math.round(e.cx - R + ((gx + 0.5) / GRID) * 2 * R)
      const cy = Math.round(e.cy - R + ((gy + 0.5) / GRID) * 2 * R)
      if (cx - B < 0 || cy - B < 0 || cx + B >= W || cy + B >= H) continue
      if (ellipseDistance(e, cx, cy) > 0.88 || ellipseDistance(g.pupil, cx, cy) < 1.2) continue
      if (hiddenAt(g, src, cx, cy, W, H)) continue
      const m = lum(cx, cy)
      if (m < 0.06 || m > 0.92) continue
      const h = B >> 1
      for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) buf[y * B + x] = lum(cx - h + x, cy - h + y)
      s1.push(lap())
      for (let y = 0; y < B; y++) {
        for (let x = 0; x < B; x++) {
          const px = cx - B + 2 * x
          const py = cy - B + 2 * y
          buf[y * B + x] = (lum(px, py) + lum(px + 1, py) + lum(px, py + 1) + lum(px + 1, py + 1)) / 4
        }
      }
      s2.push(lap())
    }
  }
  if (s1.length < 12) return { noise: 0, fineRatio: 1, blocks: s1.length }
  s1.sort((p, q) => p - q)
  s2.sort((p, q) => p - q)
  const n1 = percentile(s1, 0.1)
  const n2 = percentile(s2, 0.1)
  return {
    noise: Math.max(n1, 1.4 * n2),
    fineRatio: percentile(s1, 0.8) / Math.max(1e-6, percentile(s2, 0.8)),
    blocks: s1.length,
  }
}

// --- Automatisch verbeteren --------------------------------------------------

/** Wat "Automatisch verbeteren" aan de iris heeft gemeten (ook handig bij testen). */
export interface IrisAnalysis {
  cells: number
  /** Ongelijk licht in stops. */
  spread: number
  /** Helderheid (lineair) van donkere plekken, midden en lichte vezels, na gelijkmaken. */
  p05: number
  p50: number
  p95: number
  /** Kleurkracht (Oklab) van de iris na belichting. */
  chroma: number
  /** Hoeveel tekening er in de iris zit (stops). */
  texture: number
  noise: NoiseStats
}

function denoiseForIso(iso: number | undefined): number {
  return iso === undefined ? 0 : iso >= 3200 ? 60 : iso >= 1600 ? 45 : iso >= 800 ? 30 : iso >= 400 ? 15 : 8
}

const snap = (v: number, step: number) => Math.round(v / step) * step

/**
 * "Automatisch verbeteren": meet de iris zelf en kiest daar de regelaars bij.
 * - Licht gelijkmaken naar hoe ongelijk het licht is.
 * - Belichting en contrast zo dat de donkere holtes echt donker zijn en de
 *   lichte vezels helder, of de iris nu donkerbruin of lichtblauw is.
 * - Kleur naar hoe flets de iris is.
 * - Verscherpen niet verder dan de korrel in de foto toelaat; bij veel korrel
 *   (of een hoge ISO-waarde) meer ruis weghalen.
 */
export function autoAdjustments(raster: Raster | undefined, geometry: IrisGeometry, iso?: number, src?: IrisSampleSource): Adjustments {
  return analyzeIris(raster, geometry, iso, src).adjustments
}

export function analyzeIris(
  raster: Raster | undefined,
  geometry: IrisGeometry,
  iso?: number,
  src?: IrisSampleSource,
): { adjustments: Adjustments; analysis: IrisAnalysis | null } {
  const a = defaultAdjustments()
  a.evenLight = 0
  a.contrast = 20
  a.vibrance = 30
  a.saturation = 5
  a.clarity = 50
  a.sharpen = 30
  a.sharpenRadius = 1.2
  a.highlights = -10
  a.pupilBlack = 100
  a.denoise = Math.max(10, denoiseForIso(iso))
  if (!raster) return { adjustments: a, analysis: null }

  const s = sampleIris(raster, geometry, src)
  const f = evenLightField(s)
  const N = s.nA * s.nR
  let cells = 0
  for (let i = 0; i < N; i++) cells += f.lit[i]
  if (cells < 60) return { adjustments: a, analysis: null }

  // 1. Licht gelijkmaken.
  a.evenLight = f.spread < 0.2 ? 0 : snap(Math.min(1, (f.spread - 0.1) / 0.7) * 85, 5)
  const even = a.evenLight / 100

  // 2. Belichting: het midden van de iris op een vaste, prettige helderheid,
  //    zolang de lichte vezels daarbij niet uitbijten of dof blijven.
  const ys: number[] = []
  const tex: number[] = []
  for (let i = 0; i < N; i++) {
    if (!f.lit[i]) continue
    const y = 0.2126 * s.rgb[i * 3] + 0.7152 * s.rgb[i * 3 + 1] + 0.0722 * s.rgb[i * 3 + 2]
    ys.push(Math.max(y, 1e-4) * 2 ** (even * f.gain[i]))
    tex.push(f.resid[i])
  }
  ys.sort((p, q) => p - q)
  const p05 = percentile(ys, 0.05)
  const p50 = percentile(ys, 0.5)
  const p95 = percentile(ys, 0.95)
  let ev = Math.log2(AUTO_MID / p50)
  ev = Math.min(ev, Math.log2(AUTO_BRIGHT_MAX / p95))
  ev = Math.max(ev, Math.log2(AUTO_BRIGHT_MIN / p95))
  ev = Math.min(2.5, Math.max(-1.5, ev))
  a.exposure = snap(ev, 0.05)
  const gain = 2 ** a.exposure

  // 3. Contrast: zo weinig als nodig om de holtes donker en de vezels licht te krijgen.
  const disp = (y: number) => y ** (1 / 2.2)
  let contrast = 10
  for (; contrast < 35; contrast += 5) {
    const lo = disp(toneCurve(p05 * gain, contrast))
    const hi = disp(toneCurve(p95 * gain, contrast))
    if (lo <= 0.22 && hi >= 0.72) break
  }
  a.contrast = contrast

  // 4. Structuur: meer naarmate de iris zelf vlakker is.
  tex.sort((p, q) => p - q)
  const texture = (percentile(tex, 0.84) - percentile(tex, 0.16)) / 2
  a.clarity = snap(Math.min(75, Math.max(45, 80 - 60 * texture)), 5)

  // 5. Kleur: fletse irissen krijgen meer levendigheid, felle bijna niets.
  const cs: number[] = []
  for (let i = 0; i < N; i++) {
    if (!f.lit[i]) continue
    const k = gain * 2 ** (even * f.gain[i])
    const [, oa, ob] = linearToOklab(Math.min(1, s.rgb[i * 3] * k), Math.min(1, s.rgb[i * 3 + 1] * k), Math.min(1, s.rgb[i * 3 + 2] * k))
    cs.push(Math.hypot(oa, ob))
  }
  const chroma = median(cs)
  const want = Math.min(2.1, Math.max(1, AUTO_CHROMA / Math.max(chroma, 0.005)))
  a.saturation = want > 1.6 ? 15 : want > 1.2 ? 10 : want > 1.05 ? 5 : 0
  const rest = want / (1 + a.saturation / 100)
  a.vibrance = snap(Math.min(60, Math.max(10, ((rest - 1) / (VIBRANCE_GAIN * vibranceWeight(chroma))) * 100)), 5)

  // 6. Detail: verscherpen binnen wat de korrel toelaat.
  const noise = measureNoise(raster, geometry, src)
  // Belichting en contrast maken de korrel groter: reken met de korrel zoals hij straks te zien is.
  const n = noise.noise * Math.max(1, gain) ** (1 / 2.2) * (1 + a.contrast / 100)
  const fromNoise = Math.min(70, Math.max(0, ((n - 0.002) / 0.009) * 60))
  a.denoise = snap(Math.max(8, fromNoise, denoiseForIso(iso)), 1)
  a.sharpen = snap(Math.min(50, Math.max(10, 50 - (n - 0.003) * 4500)), 1)
  // Bij veel korrel een bredere straal: dan worden de vezels scherper en niet de korrels.
  a.sharpenRadius = snap(Math.min(2.2, Math.max(1.2, 1.2 + (n - 0.004) * 90)), 0.1)

  return { adjustments: a, analysis: { cells, spread: f.spread, p05, p50, p95, chroma, texture, noise } }
}

/** Doelwaarden (lineair licht) voor de automatische belichting. */
const AUTO_MID = 0.15
const AUTO_BRIGHT_MAX = 0.6
const AUTO_BRIGHT_MIN = 0.17
/** Kleurkracht (Oklab) waar een iris na verbeteren ongeveer op uit moet komen. */
const AUTO_CHROMA = 0.085
