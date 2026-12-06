// De eigenlijke detectie, op een verkleinde kopie van de foto.
//
// Welk beeld? Oogwit is licht in ALLE kleurkanalen; een iris is in minstens
// een kanaal donker (blauw/grijs in rood, bruin in blauw). De buitenrand
// zoeken we daarom in het LAAGSTE kanaal per pixel: daar is elke iriskleur
// donker en het oogwit licht, en de rand van de pupil in een bruine iris valt
// er vrijwel weg. De pupil zoeken we in het HOOGSTE kanaal (alleen de pupil
// is in elk kanaal donker), met een wortel erover zodat de rand ook zichtbaar
// blijft waar de iris in de schaduw van het ooglid ligt.
//
// Methode (grof naar fijn):
// 1. Grof zoeken naar de buitenrand van de iris met een integro-differentiaal
//    operator (Daugman): de cirkel waarlangs het beeld naar buiten toe het
//    sterkst lichter wordt. Alleen de linker- en rechterboog tellen mee, want
//    boven en onder ligt vaak een ooglid. De bijdrage per punt is begrensd,
//    zodat een felle reflectie of een ooglidrand de uitkomst niet kan kapen.
//    Grote cirkels krijgen een lichte voorkeur: de buitenrand is de grootste
//    sterke cirkel, structuur binnen de iris geeft kleinere.
// 2. Per kandidaat zoeken we een pupil erbinnen; het paar met de meeste steun
//    wint, gewogen met hoe goed iris en pupil bij elkaar passen (zelfde
//    midden, gewone verhouding). Zo wordt de pupil of de krans niet voor de
//    buitenrand aangezien.
// 3. Verfijnen: dezelfde operator in kleine stapjes geeft het middelpunt.
//    Daarna randpunten langs stralen: per straal het BEGIN van de overgang
//    naar het oogwit (die overgang is bij echte ogen breed en vaak onscherp;
//    de iris houdt op waar hij begint). Daaruit volgt de straal; een ellips
//    alleen als de punten daar duidelijk beter bij passen.
// 4. Reflecties binnen de iris worden gemaskeerd voordat de pupil wordt gezocht.
// 5. Oogleden: zie occlusion.ts. Ligt er een ooglid over de iris,
//    dan zoeken we de buitenrand nog een keer zonder het bedekte deel.
// 6. Zekerheid: sterkte van de rand, oogwit rondom, een pupil erbinnen, en of
//    iris en pupil bij elkaar passen.
//
// Alles hier is synchroon en zonder DOM; `detectCore` is een generator die
// tussen de stappen `yield` doet, zodat de aanroeper de browser lucht kan geven.

import type { Ellipse, Mask } from '../core/types'
import { ellipseResidual, fitCircleRobust, fitEllipse, median, type Circle, type EdgePoint, type EllipseFit } from './fit'
import { buildOcclusion, type OcclusionDebug } from './occlusion'

/** Verkleinde foto: drie vlakken, sRGB-gecodeerd, 0..1. */
export interface WorkImage {
  w: number
  h: number
  r: Float32Array
  g: Float32Array
  b: Float32Array
}

/**
 * Tussenresultaten voor controlebeelden (alleen bij het ontwikkelen): zet
 * `detectDebug.on` aan en lees na een detectie de velden uit. Coordinaten in
 * pixels van de verkleinde foto.
 */
export const detectDebug: {
  on: boolean
  candidates: { x: number; y: number; r: number; score: number; pupil?: { x: number; y: number; r: number; score: number }; total?: number }[]
  irisIdo?: { x: number; y: number; r: number; score: number }
  irisEdges: { x: number; y: number; weight: number; strength: number; angle: number }[]
  notes: Record<string, number>
  occlusion: OcclusionDebug
} = { on: false, candidates: [], irisEdges: [], notes: {}, occlusion: {} }

export interface CoreResult {
  /** In pixels van de verkleinde foto. */
  iris: Ellipse
  pupil: Ellipse
  occlusion: Mask
  confidence: number
}

// ---------------------------------------------------------------------------
// Beeldhulpjes
// ---------------------------------------------------------------------------

export function bilinear(d: Float32Array, w: number, h: number, x: number, y: number): number {
  if (!(x >= 0 && y >= 0 && x <= w - 1 && y <= h - 1)) return -1
  const x0 = x | 0
  const y0 = y | 0
  const x1 = x0 + 1 < w ? x0 + 1 : x0
  const y1 = y0 + 1 < h ? y0 + 1 : y0
  const fx = x - x0
  const fy = y - y0
  const a = d[y0 * w + x0]
  const b = d[y0 * w + x1]
  const c = d[y1 * w + x0]
  const e = d[y1 * w + x1]
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + e) * fx * fy
}

function blur(src: Float32Array, w: number, h: number, wide: boolean): Float32Array {
  // Binomiaal: [1 4 6 4 1]/16 (wide) of [1 2 1]/4.
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const k = wide ? [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16] : [0.25, 0.5, 0.25]
  const r = (k.length - 1) / 2
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let i = -r; i <= r; i++) {
        const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i
        s += src[row + xx] * k[i + r]
      }
      tmp[row + x] = s
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let i = -r; i <= r; i++) {
        const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i
        s += tmp[yy * w + x] * k[i + r]
      }
      out[y * w + x] = s
    }
  }
  return out
}

function boxDown(src: Float32Array, w: number, h: number, f: number): { d: Float32Array; w: number; h: number } {
  const ow = Math.max(1, Math.floor(w / f))
  const oh = Math.max(1, Math.floor(h / f))
  const d = new Float32Array(ow * oh)
  const inv = 1 / (f * f)
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      let s = 0
      for (let yy = 0; yy < f; yy++) {
        const row = (y * f + yy) * w + x * f
        for (let xx = 0; xx < f; xx++) s += src[row + xx]
      }
      d[y * ow + x] = s * inv
    }
  }
  return { d, w: ow, h: oh }
}

function percentile(d: Float32Array, q: number): number {
  const bins = 2048
  const hist = new Uint32Array(bins)
  for (let i = 0; i < d.length; i++) {
    const v = d[i]
    hist[v >= 1 ? bins - 1 : v <= 0 ? 0 : (v * bins) | 0]++
  }
  const target = d.length * q
  let acc = 0
  for (let i = 0; i < bins; i++) {
    acc += hist[i]
    if (acc >= target) return (i + 0.5) / bins
  }
  return 1
}

// ---------------------------------------------------------------------------
// Integro-differentiaal operator
// ---------------------------------------------------------------------------

interface Rays {
  cos: Float32Array
  sin: Float32Array
  /** 0 = rechterboog (of de hele cirkel), 1 = linkerboog. */
  side: Uint8Array
  twoSided: boolean
}

const DEG = Math.PI / 180
/** Hoe ver de randpunten het middelpunt van de operator mogen verschuiven (deel van de straal). */
const CENTRE_CLAMP = 0.005
/** Het begin van de overgang: waar de helling tot dit deel van de grootste helling is gezakt. */
const ONSET_FRAC = 0.35

/**
 * Stralen over de linker- en rechterboog. y wijst omlaag: van 40 graden boven
 * tot 50 graden onder de horizontaal, omdat het bovenooglid meestal meer
 * bedekt dan het onderooglid.
 */
function sideRays(stepDeg: number): Rays {
  const angles: number[] = []
  const side: number[] = []
  for (let a = -40; a <= 50.001; a += stepDeg) {
    angles.push(a * DEG)
    side.push(0)
    angles.push(Math.PI - a * DEG)
    side.push(1)
  }
  return { cos: Float32Array.from(angles, Math.cos), sin: Float32Array.from(angles, Math.sin), side: Uint8Array.from(side), twoSided: true }
}

function fullRays(n: number): Rays {
  const angles = Array.from({ length: n }, (_, i) => (i / n) * Math.PI * 2)
  return { cos: Float32Array.from(angles, Math.cos), sin: Float32Array.from(angles, Math.sin), side: new Uint8Array(n), twoSided: false }
}

interface Plane {
  d: Float32Array
  w: number
  h: number
  /** Optioneel: pixels die niet meetellen (reflecties), 1 = overslaan. */
  skip?: Uint8Array
}

function sample(p: Plane, x: number, y: number): number {
  if (p.skip) {
    const xi = (x + 0.5) | 0
    const yi = (y + 0.5) | 0
    if (xi >= 0 && yi >= 0 && xi < p.w && yi < p.h && p.skip[yi * p.w + xi]) return -1
  }
  return bilinear(p.d, p.w, p.h, x, y)
}

/** Hoogste bijdrage van een enkel randpunt (het beeld is genormaliseerd op wit = 1). */
const CAP = 0.25

let profBuf = new Float32Array(0)
const innerBuf = new Float32Array(512)

/**
 * Score per straal r = rStart + j * rStep (j = 0..nR-1) voor cirkels om
 * (cx, cy): het gemiddelde over de stralen van de (begrensde) toename van de
 * helderheid naar buiten toe, gemeten over een afstand van m * rStep.
 * - twoSided: links en rechts apart, en beide moeten meedoen.
 * - dark: weeg mee of het binnenste donkerder is dan de rand (voor de pupil).
 */
function ringScores(p: Plane, cx: number, cy: number, rays: Rays, rStart: number, rStep: number, nR: number, m: number, dark: boolean, out: Float32Array, over = 0) {
  const nk = rays.cos.length
  const len = nR + 4 * m
  if (profBuf.length < nk * len) profBuf = new Float32Array(nk * len)
  const P = profBuf
  for (let k = 0; k < nk; k++) {
    const c = rays.cos[k]
    const s = rays.sin[k]
    const base = k * len
    for (let j = 0; j < len; j++) {
      const r = rStart + (j - 2 * m) * rStep
      P[base + j] = r > 0 ? sample(p, cx + c * r, cy + s * r) : -1
    }
  }
  for (let j = 0; j < nR; j++) {
    let s0 = 0
    let n0 = 0
    let s1 = 0
    let n1 = 0
    let outer = 0
    for (let k = 0; k < nk; k++) {
      const b = k * len + j + 2 * m
      const i1 = P[b - m]
      const i2 = P[b - 2 * m]
      const o1 = P[b + m]
      const o2 = P[b + 2 * m]
      if (i1 < 0 || i2 < 0 || o1 < 0 || o2 < 0) continue
      let d = (o1 + o2 - i1 - i2) * 0.5
      d = d < 0 ? 0 : d > CAP ? CAP + over * (d - CAP) : d
      if (rays.side[k]) {
        s1 += d
        n1++
      } else {
        s0 += d
        n0++
        outer += o2
      }
    }
    let score: number
    if (rays.twoSided) {
      const half = nk / 2
      const a = n0 >= half * 0.5 ? s0 / n0 : 0
      const b = n1 >= half * 0.5 ? s1 / n1 : 0
      score = (a + b + Math.min(a, b)) / 3
    } else {
      score = n0 >= nk * 0.6 ? s0 / n0 : 0
      if (dark && score > 0) {
        // Hoe donker is het binnenste? Het 70e percentiel van twee ringen,
        // zodat een lampreflectie in de pupil (die een flink deel kan
        // bedekken) de pupil niet ongeldig maakt.
        const r = rStart + j * rStep
        let ni = 0
        for (let k = 0; k < nk; k += 2) {
          for (let ring = 0; ring < 2; ring++) {
            const kk = ring ? k + 1 : k
            const rr = r * (ring ? 0.8 : 0.45)
            const v = sample(p, cx + rays.cos[kk % nk] * rr, cy + rays.sin[kk % nk] * rr)
            if (v < 0) continue
            // invoegen in oplopende volgorde
            let q = ni++
            while (q > 0 && innerBuf[q - 1] > v) {
              innerBuf[q] = innerBuf[q - 1]
              q--
            }
            innerBuf[q] = v
          }
        }
        if (ni >= nk * 0.4) {
          const o = outer / n0
          const f = (o - innerBuf[Math.floor(ni * 0.7)]) / (o + 0.05)
          score *= f < 0 ? 0 : f > 1 ? 1 : f
        } else {
          score = 0
        }
      }
    }
    out[j] = score
  }
}

interface Candidate extends Circle {
  score: number
}

/** Voorkeur voor grote cirkels bij het grof zoeken; rel = straal / korte zijde. */
function sizeWeight(rel: number): number {
  return Math.pow(Math.min(Math.max(rel, 0.1), 0.5) / 0.5, 0.25)
}

/**
 * Hoe goed passen iris en pupil bij elkaar (0.1..1)? De pupil ligt vrijwel in
 * het midden van de iris (tot ongeveer 10% van de irisstraal ernaast is
 * gewoon) en is 12% tot 65% van de iris groot.
 */
export function pairPlausibility(iris: Circle, pupil: Circle): number {
  if (!(iris.r > 0)) return 0.1
  const off = Math.hypot(pupil.x - iris.x, pupil.y - iris.y) / iris.r
  const ratio = pupil.r / iris.r
  let p = 1
  if (off > 0.1) p *= Math.max(0.2, 1 - (off - 0.1) / 0.15)
  if (ratio > 0.65) p *= Math.max(0.2, 1 - (ratio - 0.65) / 0.15)
  if (ratio < 0.12) p *= Math.max(0.2, 1 - (0.12 - ratio) / 0.07)
  return Math.max(0.1, p)
}

/** Zoek de pupil binnen een (voorlopige) iris: de volledige cirkel met een donker binnenste. */
function searchPupil(p: Plane, iris: Circle, rays: Rays): Candidate {
  const step = Math.max(1, iris.r / 48)
  const rLo = Math.max(2 * step + 1, iris.r * 0.08)
  const nR = Math.max(1, Math.floor((iris.r * 0.8 - rLo) / step) + 1)
  const out = new Float32Array(nR)
  const reach = iris.r * 0.22
  const nc = Math.floor(reach / step)
  let best: Candidate = { x: iris.x, y: iris.y, r: iris.r * 0.3, score: 0 }
  for (let iy = -nc; iy <= nc; iy++) {
    for (let ix = -nc; ix <= nc; ix++) {
      const ox = ix * step
      const oy = iy * step
      if (ox * ox + oy * oy > reach * reach) continue
      ringScores(p, iris.x + ox, iris.y + oy, rays, rLo, step, nR, 1, true, out)
      for (let j = 0; j < nR; j++) {
        if (out[j] > best.score) best = { x: iris.x + ox, y: iris.y + oy, r: rLo + j * step, score: out[j] }
      }
    }
  }
  return best
}

/** Verfijn een cirkel door in steeds kleinere stapjes de beste score te zoeken. */
function refineIdo(p: Plane, c0: Circle, rays: Rays, steps: number[], hRel: number, dark: boolean, over = 0): Candidate {
  const out = new Float32Array(5)
  let best: Candidate = { ...c0, score: -1 }
  for (const s of steps) {
    const m = Math.max(1, Math.round((best.r * hRel) / s))
    const centre = { ...best }
    best = { ...best, score: -1 }
    for (let iy = -2; iy <= 2; iy++) {
      for (let ix = -2; ix <= 2; ix++) {
        const x = centre.x + ix * s
        const y = centre.y + iy * s
        ringScores(p, x, y, rays, centre.r - 2 * s, s, 5, m, dark, out, over)
        for (let j = 0; j < 5; j++) {
          // Een heel lichte voorkeur voor het midden voorkomt zwerven bij gelijke scores.
          const sc = out[j] * (1 - 0.002 * (Math.abs(ix) + Math.abs(iy) + Math.abs(j - 2)))
          if (sc > best.score) best = { x, y, r: centre.r + (j - 2) * s, score: sc }
        }
      }
    }
  }
  return best
}

function radiusAt(e: EllipseFit, ang: number): number {
  const c = Math.cos(ang - e.phi) / e.a
  const s = Math.sin(ang - e.phi) / e.b
  return 1 / Math.sqrt(c * c + s * s)
}

/**
 * Randpunten langs stralen vanuit het midden: per straal de plek binnen
 * +/- rel * r van de verwachte rand waar het beeld naar buiten toe het snelst
 * lichter wordt.
 */
function rayEdges(p: Plane, e: EllipseFit, n: number, rel: number, hRel: number, onset = 0): EdgePoint[] {
  const pts: EdgePoint[] = []
  const stepPx = 0.5
  const mean = (e.a + e.b) / 2
  const hh = Math.max(2, Math.round((mean * hRel) / stepPx))
  const span = Math.max(3, mean * rel)
  // Ruimte aan de binnenkant om vanaf de steilste plek terug te lopen naar het
  // begin van de overgang (alleen bij onset > 0).
  const extra = onset > 0 ? Math.ceil((mean * onset) / stepPx) : 0
  const nS = Math.ceil((2 * span) / stepPx) + 1 + 2 * hh + extra
  const vals = new Float32Array(nS)
  const t = Math.max(0.75, mean * 0.008)
  const deriv = (j: number) => (vals[j + hh] < 0 || vals[j - hh] < 0 ? -1 : vals[j + hh] - vals[j - hh])
  for (let k = 0; k < n; k++) {
    const ang = (k / n) * Math.PI * 2
    const cs = Math.cos(ang)
    const sn = Math.sin(ang)
    const rExp = radiusAt(e, ang)
    for (let j = 0; j < nS; j++) {
      const r = rExp - span + (j - hh - extra) * stepPx
      if (r <= 1) {
        vals[j] = -1
        continue
      }
      const x = e.x + cs * r
      const y = e.y + sn * r
      const a = sample(p, x, y)
      const b = sample(p, x - sn * t, y + cs * t)
      const d = sample(p, x + sn * t, y - cs * t)
      vals[j] = a < 0 || b < 0 || d < 0 ? -1 : (a + b + d) / 3
    }
    let bestJ = -1
    let bestD = 0
    for (let j = hh + extra; j < nS - hh; j++) {
      const d = deriv(j)
      if (d > bestD) {
        bestD = d
        bestJ = j
      }
    }
    if (bestJ <= hh + extra || bestJ >= nS - hh - 1) continue
    const d0 = deriv(bestJ - 1)
    const d2 = deriv(bestJ + 1)
    let sub = 0
    if (d0 >= 0 && d2 >= 0) {
      const den = d0 - 2 * bestD + d2
      if (den < -1e-9) sub = Math.max(-0.5, Math.min(0.5, (0.5 * (d0 - d2)) / den))
    }
    let pos = bestJ + sub
    if (extra > 0) {
      // Begin van de overgang: waar de helling naar binnen toe tot de helft is gezakt.
      const half = ONSET_FRAC * bestD
      let j = bestJ
      while (j - 1 >= hh && deriv(j - 1) >= half) j--
      if (j - 1 >= hh) {
        const dj = deriv(j)
        const dp = Math.max(0, deriv(j - 1))
        pos = Math.min(pos, j - (dj > dp ? (dj - half) / (dj - dp) : 0))
      } else {
        pos = j
      }
      // De helling is gemeten over +/- hh stappen; dat alleen al maakt een
      // scherpe rand hh stappen breed. Haal die eigen breedte er weer af.
      const dIn = bestJ + sub - pos
      pos = bestJ + sub - Math.sqrt(Math.max(0, dIn * dIn - hh * hh))
    }
    const r = rExp - span + (pos - hh - extra) * stepPx
    pts.push({ x: e.x + cs * r, y: e.y + sn * r, angle: ang, strength: bestD, weight: 0 })
  }
  return pts
}

function isSideAngle(a: number): boolean {
  // Zelfde bogen als sideRays.
  const up = Math.atan2(-Math.sin(a), Math.abs(Math.cos(a))) / DEG // graden boven de horizontaal
  return up <= 40 && up >= -50
}

/** Geef de punten een basisgewicht naar randsterkte; zwakke randen doen niet mee. */
function weigh(pts: EdgePoint[], sideOnly: boolean): number {
  const med = median(pts.filter((q) => !sideOnly || isSideAngle(q.angle)).map((q) => q.strength))
  for (const q of pts) q.weight = med > 0 && q.strength >= 0.35 * med ? Math.min(1, q.strength / med) : 0
  return med
}

/** Ellipsfit die uitschieters stap voor stap loslaat. */
function fitEllipseRobust(pts: EdgePoint[], init: EllipseFit, gates: number[]): { e: EllipseFit; w: Float64Array } {
  let e = init
  const w = Float64Array.from(pts, (q) => q.weight)
  for (const gate of gates) {
    e = fitEllipse(pts, w, e)
    const c = gate * ((e.a + e.b) / 2) + 0.75
    for (let i = 0; i < pts.length; i++) {
      const u = Math.abs(ellipseResidual(e, pts[i].x, pts[i].y)) / c
      w[i] = u >= 1 ? 0 : pts[i].weight * (1 - u * u) * (1 - u * u)
    }
  }
  return { e, w }
}

interface Support {
  /** Deel van de (zijboog)stralen waarvan het randpunt op de kromme ligt. */
  support: number
  /** Aantal punten op de kromme, over alle stralen. */
  inliers: number
  strength: number
  /** Aantal bezette hoekvakken van 10 graden, en het grootste gat. */
  covered: number
  maxGap: number
}

function supportOf(pts: EdgePoint[], e: EllipseFit, rays: number, sideOnly: boolean, sigma: number): Support {
  const mean = (e.a + e.b) / 2
  const tol = Math.max(3 * sigma, 0.012 * mean + 0.75)
  let total = 0
  let inSide = 0
  let inliers = 0
  const strengths: number[] = []
  const bins = new Uint8Array(36)
  for (const q of pts) {
    const good = q.weight > 0 && Math.abs(ellipseResidual(e, q.x, q.y)) < tol
    const counts = !sideOnly || isSideAngle(q.angle)
    if (good) {
      inliers++
      bins[Math.min(35, Math.floor((q.angle / (Math.PI * 2)) * 36))] = 1
      strengths.push(q.strength)
    }
    if (counts) {
      total++
      if (good) inSide++
    }
  }
  let covered = 0
  let gap = 0
  let maxGap = 0
  for (let i = 0; i < 72; i++) {
    if (bins[i % 36]) {
      if (i < 36) covered++
      gap = 0
    } else if (++gap > maxGap) {
      maxGap = gap
    }
  }
  const expected = rays * (sideOnly ? 0.5 : 1)
  return { support: Math.min(1, inSide / Math.max(expected, total, 1)), inliers, strength: median(strengths), covered, maxGap }
}

interface FineFit {
  ellipse: Ellipse
  support: number
  /** Mediane randsterkte van de punten die meedoen. */
  strength: number
}

function fineFit(p: Plane, c0: Circle, opts: { rel: number; relWide: number; hRel: number; sideOnlySupport: boolean; rays: number; onset?: number }): FineFit {
  const onset = opts.onset ?? 0
  const asEllipse = (c: Circle): EllipseFit => ({ x: c.x, y: c.y, a: c.r, b: c.r, phi: 0 })
  const side = opts.sideOnlySupport

  // --- cirkel ---
  const pts = rayEdges(p, asEllipse(c0), opts.rays, opts.rel, opts.hRel, onset)
  if (weigh(pts, side) <= 0 || pts.length < 8) return { ellipse: { cx: c0.x, cy: c0.y, rx: c0.r, ry: c0.r, rotation: 0 }, support: 0, strength: 0 }
  // Het begin van de overgang ligt binnen de operator-cirkel (die het midden
  // van de overgang volgt): begin de fit op de mediane afstand van de punten.
  const side0 = pts.filter((q) => q.weight > 0 && (!side || isSideAngle(q.angle)))
  const start: Circle = onset > 0 && side0.length >= 8 ? { x: c0.x, y: c0.y, r: median(side0.map((q) => Math.hypot(q.x - c0.x, q.y - c0.y))) } : c0
  let fit = fitCircleRobust(side ? pts.map((q) => (isSideAngle(q.angle) ? q : { ...q, weight: 0 })) : pts, start)
  if (side && fit.circle.r > 1) {
    // De zijbogen bepalen de cirkel; punten boven en onder (waar oogleden,
    // wimpers en hun schaduw de rand verleggen) doen alleen mee als ze op die
    // cirkel liggen.
    const tol = Math.max(3 * fit.sigma, 0.02 * fit.circle.r + 0.75)
    const sel = pts.map((q) => (isSideAngle(q.angle) || Math.abs(Math.hypot(q.x - fit.circle.x, q.y - fit.circle.y) - fit.circle.r) < tol ? q : { ...q, weight: 0 }))
    const all = fitCircleRobust(sel, fit.circle)
    if (Math.hypot(all.circle.x - fit.circle.x, all.circle.y - fit.circle.y) + Math.abs(all.circle.r - fit.circle.r) < 0.03 * fit.circle.r + 1) fit = all
  }
  if (detectDebug.on && onset > 0) detectDebug.irisEdges = pts.map((q, i) => ({ x: q.x, y: q.y, weight: fit.weights[i], strength: q.strength, angle: q.angle }))
  // De fit mag niet weglopen van de operator-uitkomst.
  const moved = Math.hypot(fit.circle.x - start.x, fit.circle.y - start.y) + Math.abs(fit.circle.r - start.r)
  const ok = moved < 0.08 * c0.r + 2 && fit.circle.r > 1
  let circle = ok ? fit.circle : start
  if (side && onset > 0) {
    // Het middelpunt van de operator (een som over de hele zijbogen) is
    // betrouwbaarder dan losse randpunten zodra schaduw of overstraling de
    // rand plaatselijk verlegt: de punten mogen het maar een klein stukje
    // verschuiven. De straal volgt daarna uit de punten zelf.
    const lim = CENTRE_CLAMP * c0.r
    const d = Math.hypot(circle.x - c0.x, circle.y - c0.y)
    if (d > lim) {
      const x = c0.x + ((circle.x - c0.x) * lim) / d
      const y = c0.y + ((circle.y - c0.y) * lim) / d
      const dist = side0.map((q) => Math.hypot(q.x - x, q.y - y))
      const r0 = median(dist)
      const near = dist.filter((v) => Math.abs(v - r0) < 0.06 * r0 + 1)
      if (near.length >= 8) {
        const r = median(near)
        fit = { ...fit, sigma: Math.max(1.4826 * median(near.map((v) => Math.abs(v - r))), 0.004 * r + 0.3) }
        circle = { x, y, r }
      }
    }
  }
  const supC = supportOf(pts, asEllipse(circle), opts.rays, side, fit.sigma)
  let result: FineFit = { ellipse: { cx: circle.x, cy: circle.y, rx: circle.r, ry: circle.r, rotation: 0 }, support: supC.support, strength: supC.strength }

  // --- ellips (oog schuin gefotografeerd)? ---
  // Eerst ruim zoeken, want de rand van een ellips ligt boven en onder verder
  // van de cirkel af; daarna nauwkeurig rond de gevonden ellips. De ellips
  // wint alleen als er duidelijk meer randpunten op liggen dan op de cirkel.
  const wide = rayEdges(p, asEllipse(circle), opts.rays, opts.relWide, opts.hRel, onset)
  if (weigh(wide, side) <= 0) return result
  const rough = fitEllipseRobust(wide, asEllipse(circle), [0.12, 0.07, 0.04]).e
  const ratio = Math.min(rough.a, rough.b) / Math.max(rough.a, rough.b)
  const meanR = (rough.a + rough.b) / 2
  const shift = Math.hypot(rough.x - circle.x, rough.y - circle.y)
  if (ratio > 0.985 || ratio < 0.7 || Math.abs(meanR - circle.r) > 0.1 * circle.r || shift > 0.08 * circle.r) return result
  let e = rough
  let near = wide
  for (let iter = 0; iter < 5; iter++) {
    near = rayEdges(p, e, opts.rays, iter < 4 ? opts.rel * 1.5 : opts.rel, opts.hRel, onset)
    if (weigh(near, side) <= 0) return result
    const next = fitEllipseRobust(near, e, iter < 4 ? [0.06, 0.035, 0.022] : [0.04, 0.025, 0.018]).e
    const change = Math.hypot(next.x - e.x, next.y - e.y) + Math.abs(next.a - e.a) + Math.abs(next.b - e.b)
    e = next
    if (iter < 3 && change < 0.002 * circle.r) iter = 3
  }
  const ratio2 = Math.min(e.a, e.b) / Math.max(e.a, e.b)
  const supE = supportOf(near, e, opts.rays, side, 0)
  if (detectDebug.on && onset > 0) Object.assign(detectDebug.notes, { ratio2, phi: e.phi * 57.3, eIn: supE.inliers, cIn: supC.inliers, eSup: supE.support, cSup: supC.support, covered: supE.covered, maxGap: supE.maxGap, rays: opts.rays })
  if (ratio2 < 0.985 && ratio2 > 0.7 && supE.covered >= 24 && supE.maxGap <= 10 && supE.inliers >= 0.62 * opts.rays && supE.inliers >= supC.inliers + Math.max(0.06 * opts.rays, 0.1 * supC.inliers)) {
    // rx hoort bij de as die het dichtst bij horizontaal ligt (draaiing binnen +/- 45 graden).
    const flip = Math.abs(e.phi) > Math.PI / 4
    const rotation = flip ? e.phi - Math.sign(e.phi) * (Math.PI / 2) : e.phi
    result = { ellipse: { cx: e.x, cy: e.y, rx: flip ? e.b : e.a, ry: flip ? e.a : e.b, rotation }, support: supE.support, strength: supE.strength }
  }
  return result
}


// ---------------------------------------------------------------------------
// Hoofdroutine
// ---------------------------------------------------------------------------

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

export function* detectCore(img: WorkImage): Generator<void, CoreResult> {
  const { w, h } = img
  const n = w * h
  const S = Math.min(w, h)

  // V = hoogste kanaal: de pupil is in elk kanaal donker, een iris (ook een
  // donkerbruine) is in minstens een kanaal lichter.
  // M = laagste kanaal: oogwit is in elk kanaal licht, een iris niet.
  const V = new Float32Array(n)
  const M = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    V[i] = Math.max(img.r[i], img.g[i], img.b[i])
    M[i] = Math.min(img.r[i], img.g[i], img.b[i])
  }
  // Normaliseren op het witpunt, zodat onderbelichte foto's hetzelfde werken.
  const gain = 1 / Math.max(percentile(V, 0.995), 1e-3)
  for (const plane of [img.r, img.g, img.b, V, M]) {
    for (let i = 0; i < n; i++) {
      const v = plane[i] * gain
      plane[i] = v > 1.5 ? 1.5 : v
    }
  }
  // Het laagste kanaal toont de buitenrand het best (zie boven).
  const Rb = blur(M, w, h, true)
  // Voor de pupil: wortel van de helderheid. Zo blijft de pupilrand ook
  // zichtbaar waar de iris in de schaduw van het ooglid bijna zwart is.
  const Vb = blur(V, w, h, true)
  for (let i = 0; i < n; i++) Vb[i] = Math.sqrt(Vb[i])
  yield

  // --- 1. grof zoeken ---
  const g = Math.max(1, Math.round(Math.max(w, h) / 180))
  const rc = boxDown(M, w, h, g)
  const vc = boxDown(V, w, h, g)
  const Rc: Plane = { d: blur(rc.d, rc.w, rc.h, false), w: rc.w, h: rc.h }
  const Vc: Plane = { d: blur(vc.d, vc.w, vc.h, false), w: vc.w, h: vc.h }
  for (let i = 0; i < Vc.d.length; i++) Vc.d[i] = Math.sqrt(Vc.d[i])
  const Sc = Math.min(Rc.w, Rc.h)
  const coarseSide = sideRays(7.5)
  const rLo = Math.max(4, Math.round(0.12 * Sc))
  const rHi = Math.round(0.85 * Sc)
  const nR = rHi - rLo + 1
  const out = new Float32Array(nR)
  const found: Candidate[] = []
  const cStep = Sc >= 60 ? 2 : 1
  for (let y = Math.round(Rc.h * 0.1); y <= Rc.h * 0.9; y += cStep) {
    for (let x = Math.round(Rc.w * 0.15); x <= Rc.w * 0.85; x += cStep) {
      ringScores(Rc, x, y, coarseSide, rLo, 1, nR, 1, false, out)
      // De drie beste lokale maxima over r.
      let a = -1
      let b = -1
      let c = -1
      for (let j = 0; j < nR; j++) {
        const v = out[j]
        if (v <= 0 || (j > 0 && out[j - 1] > v) || (j < nR - 1 && out[j + 1] >= v)) continue
        if (a < 0 || v > out[a]) {
          c = b
          b = a
          a = j
        } else if (b < 0 || v > out[b]) {
          c = b
          b = j
        } else if (c < 0 || v > out[c]) {
          c = j
        }
      }
      for (const j of [a, b, c]) if (j >= 0) found.push({ x, y, r: rLo + j, score: out[j] })
    }
    yield
  }
  // De buitenrand van de iris is de GROOTSTE sterke cirkel in beeld; structuur
  // binnen de iris (krans, crypten) en de pupil geven kleinere cirkels. Een
  // lichte voorkeur voor grote cirkels zet de echte rand vooraan.
  for (const c of found) c.score *= sizeWeight(c.r / Sc)
  found.sort((p, q) => q.score - p.score)
  const top: Candidate[] = []
  for (const c of found) {
    if (top.length >= 8) break
    if (top.some((t) => Math.hypot(t.x - c.x, t.y - c.y) < 0.3 * t.r && Math.abs(t.r - c.r) < 0.2 * t.r)) continue
    top.push(c)
  }
  yield

  // --- 2. beste paar iris + pupil ---
  const pupilRaysCoarse = fullRays(32)
  const up = (c: Circle): Circle => ({ x: (c.x + 0.5) * g - 0.5, y: (c.y + 0.5) * g - 0.5, r: c.r * g })
  if (detectDebug.on) {
    detectDebug.candidates = []
    detectDebug.notes = {}
  }
  let bestPair: { iris: Candidate; pupil: Candidate; score: number } | null = null
  for (const c of top) {
    const pu = searchPupil(Vc, c, pupilRaysCoarse)
    // Iris en pupil moeten bij elkaar passen: ongeveer hetzelfde middelpunt
    // en een pupil van gewone grootte.
    const score = (c.score + pu.score) * pairPlausibility(c, pu)
    if (detectDebug.on) detectDebug.candidates.push({ ...up(c), score: c.score, pupil: { ...up(pu), score: pu.score }, total: score })
    if (!bestPair || score > bestPair.score) bestPair = { iris: c, pupil: pu, score }
  }
  const fallback: Circle = { x: w / 2, y: h / 2, r: S * 0.38 }
  const iris0 = bestPair ? up(bestPair.iris) : fallback
  yield

  // --- 3. buitenrand verfijnen ---
  const Rp: Plane = { d: Rb, w, h }
  const steps = [...new Set([g, Math.max(1, Math.round(g / 2)), 1])]
  const irisRays = sideRays(2)
  const irisOpts = { rel: 0.05, relWide: 0.16, hRel: 0.012, sideOnlySupport: true, rays: 240, onset: 0.14 }
  let irisIdo = refineIdo(Rp, iris0, irisRays, steps, 0.012, false, 0.2)
  let irisFit = fineFit(Rp, irisIdo, irisOpts)
  let iris = irisFit.ellipse
  let irisR = (iris.rx + iris.ry) / 2
  let irisC: Circle = { x: iris.cx, y: iris.cy, r: irisR }
  yield

  // --- 4. reflecties binnen de iris maskeren ---
  const skip = specularMask(img, irisC)
  yield

  // --- 5. pupil ---
  const Vp: Plane = { d: Vb, w, h, skip }
  const pupil0 = searchPupil(Vp, irisC, fullRays(48))
  const pStep = Math.max(1, irisR / 48)
  const pSteps = [...new Set([Math.max(1, Math.round(pStep)), Math.max(1, Math.round(pStep / 2)), 1])]
  const pupilIdo = refineIdo(Vp, pupil0, fullRays(90), pSteps, 0.03, true)
  const pupilFit = pupilIdo.score > 0 ? fineFit(Vp, pupilIdo, { rel: 0.12, relWide: 0.2, hRel: 0.03, sideOnlySupport: false, rays: 180 }) : null
  const pupil: Ellipse = pupilFit ? pupilFit.ellipse : { cx: iris.cx, cy: iris.cy, rx: irisR * 0.3, ry: irisR * 0.3, rotation: 0 }
  const pupilR = (pupil.rx + pupil.ry) / 2
  yield

  // --- 6. oogleden en wimpers ---
  let occlusion = buildOcclusion(img, iris, pupil, skip, detectDebug.on ? (detectDebug.occlusion = {}) : undefined)
  yield

  // --- 6b. met een ooglid over de iris: buitenrand opnieuw, zonder het bedekte deel ---
  // Een ooglid dat tot in de zijbogen reikt trekt de cirkel naar zich toe. Nu
  // we weten waar het ligt, zoeken we de rand nog eens en slaan we alles
  // onder het masker over.
  const lidSkip = new Uint8Array(n)
  let covered = 0
  for (let i = 0; i < n; i++) if (occlusion.data[i] > 127) lidSkip[i] = 1
  {
    const xa = Math.max(0, Math.floor(irisC.x - irisR))
    const xb = Math.min(w - 1, Math.ceil(irisC.x + irisR))
    const ya = Math.max(0, Math.floor(irisC.y - irisR))
    const yb = Math.min(h - 1, Math.ceil(irisC.y + irisR))
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        if (lidSkip[y * w + x] && (x - irisC.x) ** 2 + (y - irisC.y) ** 2 < irisR * irisR) covered++
      }
    }
  }
  if (covered > 0.03 * Math.PI * irisR * irisR) {
    const Rp2: Plane = { d: Rb, w, h, skip: lidSkip }
    const ido2 = refineIdo(Rp2, irisIdo, irisRays, steps, 0.012, false, 0.2)
    yield
    const fit2 = ido2.score > 0 ? fineFit(Rp2, ido2, irisOpts) : null
    if (fit2 && fit2.support >= 0.7 * irisFit.support) {
      irisIdo = ido2
      irisFit = fit2
      iris = fit2.ellipse
      irisR = (iris.rx + iris.ry) / 2
      irisC = { x: iris.cx, y: iris.cy, r: irisR }
      yield
      occlusion = buildOcclusion(img, iris, pupil, skip, detectDebug.on ? (detectDebug.occlusion = {}) : undefined)
    }
  }
  if (detectDebug.on) detectDebug.irisIdo = { ...irisIdo }
  yield

  // --- 7. zekerheid ---
  // De buitenrand telt alleen als er ook echt oogwit omheen ligt: buiten de
  // cirkel moet het links en rechts duidelijk lichter zijn dan erbinnen. Een
  // cirkel om structuur midden in de iris valt daarmee door de mand.
  const surround = surroundContrast(Rp, irisC, occlusion.data)
  const cIris =
    clamp01((irisFit.support - 0.25) / 0.4) * clamp01(irisFit.strength / 0.04) * clamp01(irisIdo.score / 0.03) * clamp01((surround - 0.04) / 0.12)
  const cPupil = pupilFit ? clamp01((pupilFit.support - 0.25) / 0.4) * clamp01(pupilFit.strength / 0.02) * clamp01(pupilIdo.score / 0.015) : 0
  const ratio = pupilR / irisR
  const offset = Math.hypot(pupil.cx - iris.cx, pupil.cy - iris.cy) / irisR
  // Iris en pupil die niet bij elkaar passen (pupil ver uit het midden, of
  // bijna zo groot als de iris) betekenen dat een van de twee fout is.
  let sane = pairPlausibility(irisC, { x: pupil.cx, y: pupil.cy, r: pupilR })
  if (irisR < 0.1 * S || irisR > 0.95 * S) sane *= 0.4
  const confidence = clamp01(cIris * (0.3 + 0.7 * cPupil) * sane)
  if (detectDebug.on) {
    Object.assign(detectDebug.notes, { iSup: irisFit.support, iStr: irisFit.strength, iIdo: irisIdo.score, pSup: pupilFit?.support ?? -1, pStr: pupilFit?.strength ?? -1, pIdo: pupilIdo.score, ratio, offset, surround, plaus: sane })
  }

  return { iris, pupil, occlusion, confidence }
}

/**
 * Is het buiten de cirkel (oogwit) lichter dan erbinnen (iris)? Gemeten op de
 * zijbogen, links en rechts apart, zonder wat onder een ooglid ligt. Ongeveer
 * 0 als de cirkel midden in de iris ligt, 0.3 tot 0.7 voor een echte irisrand.
 * In principe telt de zwakste kant. Maar bij een echt oog ligt het oogwit aan
 * een kant soms in de schaduw (neus, ooghoek) en is het daar niet lichter dan
 * de iris; is de andere kant dan overduidelijk oogwit, dan telt die, met
 * aftrek. Een cirkel midden in de iris haalt dat aan geen van beide kanten.
 */
const ONE_SIDED = 0.25
function surroundContrast(p: Plane, c: Circle, lid?: Uint8Array): number {
  const at = (x: number, y: number): number => {
    if (lid) {
      const xi = Math.round(x)
      const yi = Math.round(y)
      if (xi >= 0 && yi >= 0 && xi < p.w && yi < p.h && lid[yi * p.w + xi] > 127) return -1
    }
    return bilinear(p.d, p.w, p.h, x, y)
  }
  let worst = Infinity
  let best = -Infinity
  for (const base of [0, Math.PI]) {
    const inside: number[] = []
    const outside: number[] = []
    for (let a = -35; a <= 45; a += 5) {
      const cs = Math.cos(base === 0 ? a * DEG : Math.PI - a * DEG)
      const sn = Math.sin(a * DEG)
      for (const f of [0.8, 0.86, 0.92]) {
        const v = at(c.x + cs * c.r * f, c.y + sn * c.r * f)
        if (v >= 0) inside.push(v)
      }
      for (const f of [1.08, 1.14, 1.2]) {
        const v = at(c.x + cs * c.r * f, c.y + sn * c.r * f)
        if (v >= 0) outside.push(v)
      }
    }
    if (inside.length < 12 || outside.length < 12) continue
    const i = median(inside)
    const o = median(outside)
    const v = (o - i) / (o + i + 0.05)
    worst = Math.min(worst, v)
    best = Math.max(best, v)
  }
  return worst === Infinity ? 0 : Math.max(worst, best - ONE_SIDED)
}

/**
 * Reflecties van de lamp binnen de iris: pixels die in alle kanalen minstens
 * zo licht zijn als het oogwit. Het resultaat is iets uitgedijd.
 */
export function specularMask(img: WorkImage, iris: Circle): Uint8Array {
  const { w, h } = img
  const n = w * h
  const minC = new Float32Array(n)
  for (let i = 0; i < n; i++) minC[i] = Math.min(img.r[i], img.g[i], img.b[i])
  // Oogwit: links en rechts net buiten de iris.
  const ring: number[] = []
  for (let a = -30; a <= 30; a += 3) {
    for (const base of [0, Math.PI]) {
      for (const f of [1.07, 1.11, 1.15]) {
        const v = bilinear(minC, w, h, iris.x + Math.cos(base + a * DEG) * iris.r * f, iris.y + Math.sin(base + a * DEG) * iris.r * f)
        if (v >= 0) ring.push(v)
      }
    }
  }
  const p999 = percentile(minC, 0.999)
  const sclera = ring.length >= 10 ? median(ring) : p999 * 0.9
  const thr = Math.min(1.08 * sclera, Math.max(sclera, 0.96 * p999))
  const raw = new Uint8Array(n)
  const x0 = Math.max(0, Math.floor(iris.x - iris.r))
  const x1 = Math.min(w - 1, Math.ceil(iris.x + iris.r))
  const y0 = Math.max(0, Math.floor(iris.y - iris.r))
  const y1 = Math.min(h - 1, Math.ceil(iris.y + iris.r))
  const r2 = iris.r * iris.r * 0.96 * 0.96
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - iris.x
      const dy = y - iris.y
      if (dx * dx + dy * dy < r2 && minC[y * w + x] >= thr) raw[y * w + x] = 1
    }
  }
  // Uitdijen met de zachte rand van de reflectie.
  const grow = Math.max(1, Math.round(iris.r * 0.02))
  const tmp = new Uint8Array(n)
  const outMask = new Uint8Array(n)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let v = 0
      for (let i = -grow; i <= grow && !v; i++) {
        const xx = x + i
        if (xx >= 0 && xx < w && raw[y * w + xx]) v = 1
      }
      tmp[y * w + x] = v
    }
  }
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let v = 0
      for (let i = -grow; i <= grow && !v; i++) {
        const yy = y + i
        if (yy >= 0 && yy < h && tmp[yy * w + x]) v = 1
      }
      outMask[y * w + x] = v
    }
  }
  return outMask
}
