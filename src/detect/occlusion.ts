// Masker van de oogleden die over de iris vallen.
//
// Hoe herken je een ooglid? Niet aan "huidskleur": op echte foto's is het
// bovenooglid vaak donkerrood (schaduw), het onderooglid bleekroze, en een
// iris kan de huid weerspiegelen. Wel aan drie dingen samen:
//
// 1. Kleur, geleerd uit de foto zelf. De iris: de vrije zijkanten (links en
//    rechts van de pupil ligt zelden iets over de iris). Het ooglid: de huid
//    vlak boven en vlak onder de iriscirkel, want het ooglid dat over de iris
//    valt is hetzelfde stuk huid in hetzelfde licht. Een pixel telt als huid
//    als zijn kleur daar duidelijk vaker voorkomt dan op de iris.
// 2. Een ooglid komt van buiten: per kolom lopen we van de rand van de cirkel
//    naar het midden zolang we huid zien. Wimpers en schaduw breken dat niet
//    af, gewone iris wel.
// 3. Een ooglid heeft een rand, en waar het de iris afdekt is de rand van de
//    iris zelf niet te zien. Is de irisrand wel zichtbaar en ontbreekt een
//    overgang bij het gevonden punt, dan is het geen ooglid maar bijvoorbeeld
//    de mengkleur van iris en oogwit, of een iris die de huid weerspiegelt.
//
// Door de gevonden randpunten leggen we een vloeiende boog (parabool); alles
// voorbij de boog is masker. De rand van het masker is dus altijd een gladde
// lijn: hij wordt de zichtbare rand van het kunstwerk.
//
// Bewust niet: losse wimpers die over de iris hangen, en de schaduw of
// weerspiegeling onder het ooglid. Dat is iris met iets eroverheen; een masker
// per haartje geeft een rafelige rand. Dat hoort bij "reflecties verwijderen".
//
// Bekende beperkingen: een reepje ooglid dunner dan ongeveer 5% van de
// irisstraal wordt niet gevonden; huid die even licht en kleurloos is als het
// oogwit ook niet; en huid die in kleur en helderheid op de iris lijkt
// (donkere huid boven een bruine iris) evenmin. De gebruiker werkt het masker
// dan met de kwast bij.

import { ellipseDistance } from '../core/geometry'
import type { Ellipse, Mask } from '../core/types'
import type { WorkImage } from './core'

const BINS = 20
/** Tot deze afstand is de zijkant van de iris betrouwbaar als voorbeeld van "zo ziet de iris eruit". */
const PURE = 0.85

/** De huid voor het kleurmodel halen we uit deze strook rond de cirkel (deel van de irisstraal). */
const OUT_NEAR = 1.03
const OUT_FAR = 1.35
/** Huid: minstens zo vaak in de strook buiten de cirkel, en zoveel keer vaker dan op de iris. */
const OUT_MIN = 0.003
const OUT_RATIO = 4
/** Gewone iris: een kleur die minstens zo vaak op de zijkanten van de iris voorkomt. */
const IRIS_MIN = 0.004
/** De overgang bij de ooglidboog moet minstens zoveel keer sterker zijn dan die bij de (afgedekte) irisrand. */
const EDGE_RATIO = 1.5
/** ... en op zichzelf minstens zo sterk (zie `contrast`). */
const EDGE_MIN = 0.1
/** Tot hier (deel van de irisstraal) kijken we ook net buiten de cirkel. */
const EDGE_OUT = 1.1
/** Zoveel (deel van de irisstraal) schuift de maskerrand voorbij de gevonden ooglidrand: de natte rand en de schaduwlijn van het ooglid horen niet bij de iris. */
const PAD = 0.025
/** Halve breedte van de zachte maskerrand, in pixels van de werkkopie. */
const FEATHER = 1
/** Onder deze helderheid zegt de kleur van een pixel niets meer. */
const DARK = 0.035
/** Zonder kleurmodel: huid is minstens zo rood (zie `redness`); oogwit en witte reflecties zitten rond 0. */
const SKIN_RED = 0.1
/** Zoveel roder dan de iris zelf moet huid minstens zijn. */
const RED_MARGIN = 0.06

/** Hoe rood een pixel is, los van de helderheid: (rood - blauw) / som. Huid ongeveer 0.15 tot 0.4. */
function redness(r: number, g: number, b: number): number {
  return (r - b) / (r + g + b + 0.02)
}

// --- kleurmodel: een histogram over (helderheid, aandeel rood, aandeel groen) ---
const NL = 10
const NR = 14
const NG = 10
const HIST = NL * NR * NG

/** Plaats van een kleur in het histogram (drie gebroken indexen), of false als de pixel te donker is. */
function colourCell(r: number, g: number, b: number, out: Float32Array): boolean {
  const sum = r + g + b
  if (sum < 3 * DARK) return false
  const l = Math.sqrt(Math.min(1.2, sum / 3) / 1.2) * (NL - 1)
  const cr = ((r / sum - 0.2) / 0.6) * (NR - 1)
  const cg = ((g / sum - 0.1) / 0.4) * (NG - 1)
  out[0] = l
  out[1] = cr < 0 ? 0 : cr > NR - 1 ? NR - 1 : cr
  out[2] = cg < 0 ? 0 : cg > NG - 1 ? NG - 1 : cg
  return true
}

class ColourModel {
  h = new Float32Array(HIST)
  n = 0
  /** Hoogste dichtheid (na `finish`). */
  peak = 0
  private cell = new Float32Array(3)
  add(r: number, g: number, b: number) {
    const c = this.cell
    if (!colourCell(r, g, b, c)) return
    const l0 = Math.min(NL - 2, c[0] | 0)
    const r0 = Math.min(NR - 2, c[1] | 0)
    const g0 = Math.min(NG - 2, c[2] | 0)
    const fl = c[0] - l0
    const fr = c[1] - r0
    const fg = c[2] - g0
    for (let a = 0; a < 2; a++) {
      for (let b2 = 0; b2 < 2; b2++) {
        for (let d = 0; d < 2; d++) {
          this.h[((l0 + a) * NR + r0 + b2) * NG + g0 + d] += (a ? fl : 1 - fl) * (b2 ? fr : 1 - fr) * (d ? fg : 1 - fg)
        }
      }
    }
    this.n++
  }
  /** Gladstrijken en normaliseren (som = 1). */
  finish() {
    const dims = [NL, NR, NG]
    const strides = [NR * NG, NG, 1]
    const tmp = new Float32Array(HIST)
    for (let ax = 0; ax < 3; ax++) {
      const st = strides[ax]
      const len = dims[ax]
      tmp.set(this.h)
      for (let i = 0; i < HIST; i++) {
        const p = ((i / st) | 0) % len
        const a = p > 0 ? tmp[i - st] : tmp[i]
        const b = p < len - 1 ? tmp[i + st] : tmp[i]
        this.h[i] = 0.25 * a + 0.5 * tmp[i] + 0.25 * b
      }
    }
    let sum = 0
    for (let i = 0; i < HIST; i++) sum += this.h[i]
    if (sum > 0) for (let i = 0; i < HIST; i++) this.h[i] /= sum
    this.peak = 0
    for (let i = 0; i < HIST; i++) if (this.h[i] > this.peak) this.peak = this.h[i]
  }
  /** Dichtheid bij deze kleur (dichtstbijzijnde vakje). */
  at(r: number, g: number, b: number): number {
    const c = this.cell
    if (!colourCell(r, g, b, c)) return 0
    return this.h[(Math.round(c[0]) * NR + Math.round(c[1])) * NG + Math.round(c[2])]
  }
}

function median(v: number[]): number {
  if (!v.length) return 0
  const s = [...v].sort((p, q) => p - q)
  return s[s.length >> 1]
}

/** Kleurverschil tussen twee plekken (gemiddeld over 3 x 3), relatief aan de helderheid: 0 = gelijk. */
function contrast(img: WorkImage, xa: number, ya: number, xb: number, yb: number): number {
  const a = [0, 0, 0]
  const b = [0, 0, 0]
  for (const [p, px, py] of [[a, xa, ya], [b, xb, yb]] as [number[], number, number][]) {
    const cx = Math.max(1, Math.min(img.w - 2, Math.round(px)))
    const cy = Math.max(1, Math.min(img.h - 2, Math.round(py)))
    for (let yy = cy - 1; yy <= cy + 1; yy++) {
      for (let xx = cx - 1; xx <= cx + 1; xx++) {
        const i = yy * img.w + xx
        p[0] += img.r[i] / 9
        p[1] += img.g[i] / 9
        p[2] += img.b[i] / 9
      }
    }
  }
  return (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / (a[0] + a[1] + a[2] + b[0] + b[1] + b[2] + 0.06)
}

function quantile(sorted: Float32Array, q: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]
}

interface Lid {
  a: number
  b: number
  c: number
}

/**
 * Robuuste parabool y = a + b u + c u^2 door de punten; null als er geen
 * duidelijke boog is. Met `cFixed` ligt de kromming vast en zoeken we alleen
 * hoogte en helling.
 */
function fitLid(us: number[], ys: number[], ws: number[], R: number, upper: boolean, cFixed?: number): Lid | null {
  const n = us.length
  if (n < Math.max(8, 0.25 * R)) return null
  let a = 0
  let b = 0
  let c = 0
  const sorted = [...ys].sort((p, q) => p - q)
  a = sorted[n >> 1]
  const w = Float64Array.from(ws)
  let sigma = R
  for (let iter = 0; iter < 8; iter++) {
    // Gewogen kleinste kwadraten, 3 onbekenden.
    const M = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]
    const v = [0, 0, 0]
    for (let i = 0; i < n; i++) {
      const f = [1, us[i], us[i] * us[i]]
      for (let p = 0; p < 3; p++) {
        v[p] += w[i] * f[p] * ys[i]
        for (let q = 0; q < 3; q++) M[p][q] += w[i] * f[p] * f[q]
      }
    }
    if (cFixed === undefined) {
      const sol = solve3(M, v)
      if (!sol) return null
      ;[a, b, c] = sol
    } else {
      // Twee onbekenden: trek de vaste kromming van de punten af.
      c = cFixed
      const v0 = v[0] - c * M[0][2]
      const v1 = v[1] - c * M[1][2]
      const det = M[0][0] * M[1][1] - M[0][1] * M[1][0]
      if (Math.abs(det) < 1e-9) return null
      a = (v0 * M[1][1] - v1 * M[0][1]) / det
      b = (M[0][0] * v1 - M[1][0] * v0) / det
    }
    const res = us.map((u, i) => Math.abs(ys[i] - (a + b * u + c * u * u)))
    const med = [...res].sort((p, q) => p - q)[n >> 1]
    sigma = Math.max(1.4826 * med, 0.01 * R + 0.5)
    for (let i = 0; i < n; i++) {
      const t = res[i] / (3 * sigma)
      w[i] = t >= 1 ? 0 : ws[i] * (1 - t * t) * (1 - t * t)
    }
  }
  let inl = 0
  for (let i = 0; i < n; i++) if (w[i] > 0) inl++
  if (inl < 0.6 * n) return null
  // Een ooglid buigt van het midden af (boven: hol naar beneden); te sterke
  // of omgekeerde krommingen wijzen op iets anders dan een ooglid.
  const curve = upper ? c : -c
  if (curve < -0.2 * R || curve > 0.6 * R || Math.abs(b) > 0.8 * R) return null
  return { a, b, c }
}

function solve3(M: number[][], v: number[]): number[] | null {
  const A = M.map((row, i) => [...row, v[i]])
  for (let c = 0; c < 3; c++) {
    let piv = c
    for (let r = c + 1; r < 3; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r
    if (Math.abs(A[piv][c]) < 1e-9) return null
    ;[A[c], A[piv]] = [A[piv], A[c]]
    for (let r = 0; r < 3; r++) {
      if (r === c) continue
      const f = A[r][c] / A[c][c]
      for (let k = c; k < 4; k++) A[r][k] -= f * A[c][k]
    }
  }
  return A.map((row, i) => row[3] / A[i][i])
}

/** Tussenresultaten voor controlebeelden (alleen bij het ontwikkelen). */
export interface OcclusionDebug {
  /** Per pixel: 0 = gewone iris of buiten beeld, 1 = huid, 2 = veel donkerder dan de iris, 3 = reflectie, 4 = iets anders. */
  cls?: Uint8Array
  /** Gevonden ooglidpunten: x, y, x, y, ... */
  lidPoints?: number[]
  /** Per ooglid ('boven', 'onder'): meetwaarden van de controles. */
  notes?: Record<string, number[]>
}

export function buildOcclusion(img: WorkImage, iris: Ellipse, pupil: Ellipse, spec: Uint8Array, debug?: OcclusionDebug): Mask {
  const { w, h } = img
  const n = w * h
  const mask = new Uint8Array(n)
  const R = (iris.rx + iris.ry) / 2
  const ext = Math.max(iris.rx, iris.ry) * EDGE_OUT
  const x0 = Math.max(0, Math.floor(iris.cx - ext))
  const x1 = Math.min(w - 1, Math.ceil(iris.cx + ext))
  const y0 = Math.max(0, Math.floor(iris.cy - ext))
  const y1 = Math.min(h - 1, Math.ceil(iris.cy + ext))
  if (x1 - x0 < 8 || y1 - y0 < 8) return { width: w, height: h, data: mask }

  // --- per pixel: afstand tot het midden (0..1) en soort ---
  // kind: 0 = buiten de iris, 1 = iris, 2 = pupil, 3 = reflectie
  const rho = new Float32Array(n).fill(9)
  const kind = new Uint8Array(n)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = ellipseDistance(iris, x, y)
      if (d >= EDGE_OUT) continue
      const i = y * w + x
      rho[i] = d
      if (d >= 1) continue
      kind[i] = ellipseDistance(pupil, x, y) < 1.1 ? 2 : spec[i] ? 3 : 1
    }
  }

  // --- referentie: de vrije zijkanten, per ring ---
  // Per ring: hoe licht is de iris hier (per kanaal), hoe donker, en hoe rood.
  // (De kleurmodellen hieronder kennen geen plaats; een lichte tint die rond
  // de pupil gewoon is, is aan de buitenkant van de iris juist verdacht.)
  const lists: number[][][] = Array.from({ length: BINS }, () => [[], [], [], [], []])
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x
      if (kind[i] !== 1) continue
      const dx = x - iris.cx
      const dy = y - iris.cy
      if (Math.abs(dy) > 0.5 * Math.hypot(dx, dy)) continue // binnen 30 graden van horizontaal
      const l = lists[Math.min(BINS - 1, (rho[i] * BINS) | 0)]
      l[0].push(img.r[i])
      l[1].push(img.g[i])
      l[2].push(img.b[i])
      l[3].push((img.r[i] + img.g[i] + img.b[i]) / 3)
      l[4].push(redness(img.r[i], img.g[i], img.b[i]))
    }
  }
  const hiThr = new Float32Array(BINS * 3).fill(Infinity)
  const midThr = new Float32Array(BINS * 3).fill(Infinity)
  const loThr = new Float32Array(BINS).fill(-1)
  const redThr = new Float32Array(BINS).fill(Infinity)
  const valid = new Uint8Array(BINS)
  for (let k = 0; k < BINS; k++) {
    if (lists[k][0].length < 25) continue
    valid[k] = 1
    for (let c = 0; c < 3; c++) {
      const s = Float32Array.from(lists[k][c]).sort()
      const p50 = quantile(s, 0.5)
      const p97 = quantile(s, 0.97)
      hiThr[k * 3 + c] = p97 + Math.max(0.05, 0.6 * (p97 - p50))
      midThr[k * 3 + c] = quantile(s, 0.9)
    }
    const s = Float32Array.from(lists[k][3]).sort()
    loThr[k] = 0.55 * quantile(s, 0.1)
    const q = Float32Array.from(lists[k][4]).sort()
    const q50 = quantile(q, 0.5)
    const q95 = quantile(q, 0.95)
    redThr[k] = q95 + Math.max(RED_MARGIN, 0.6 * (q95 - q50))
  }
  // Ringen zonder metingen nemen de dichtstbijzijnde ring over.
  for (let k = 0; k < BINS; k++) {
    if (valid[k]) continue
    let best = -1
    for (let j = 0; j < BINS; j++) if (valid[j] && (best < 0 || Math.abs(j - k) < Math.abs(best - k))) best = j
    if (best < 0) return { width: w, height: h, data: mask }
    for (let c = 0; c < 3; c++) {
      hiThr[k * 3 + c] = hiThr[best * 3 + c]
      midThr[k * 3 + c] = midThr[best * 3 + c]
    }
    loThr[k] = loThr[best]
    redThr[k] = redThr[best]
  }

  // De buitenste ringen zijn geen zuivere iris: de overgang naar het oogwit is
  // breed en de cirkel ligt zelden op de procent nauwkeurig, dus daar meten we
  // oogwit mee en wordt de drempel te hoog om huid nog te herkennen. Die
  // ringen nemen de drempel over van de laatste ring die wel zuiver is.
  const lastPure = Math.floor(PURE * BINS) - 1
  for (let k = lastPure + 1; k < BINS; k++) {
    for (let c = 0; c < 3; c++) {
      hiThr[k * 3 + c] = Math.min(hiThr[k * 3 + c], hiThr[lastPure * 3 + c])
      midThr[k * 3 + c] = Math.min(midThr[k * 3 + c], midThr[lastPure * 3 + c])
    }
    redThr[k] = redThr[lastPure]
  }

  // --- kleurmodellen ---
  // De iris zelf: de vrije zijkanten. Het ooglid: de huid vlak boven (of
  // onder) de iriscirkel, want het ooglid dat over de iris valt is hetzelfde
  // stuk huid in hetzelfde licht. Zo hoeven we niet te weten welke kleur huid
  // "hoort" te hebben: donkerrood in de schaduw of bleekroze, het telt als het
  // op de huid net buiten de cirkel lijkt en niet op deze iris.
  const scl: number[] = []
  const irisModel = new ColourModel()
  const outModel = [new ColourModel(), new ColourModel()] // boven, onder
  const far = Math.ceil(Math.max(iris.rx, iris.ry) * OUT_FAR)
  const ya = Math.max(0, Math.floor(iris.cy - far))
  const yb = Math.min(h - 1, Math.ceil(iris.cy + far))
  const xa = Math.max(0, Math.floor(iris.cx - far))
  const xb = Math.min(w - 1, Math.ceil(iris.cx + far))
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const i = y * w + x
      const dx = x - iris.cx
      const dy = y - iris.cy
      const side = Math.abs(dy) <= 0.5 * Math.hypot(dx, dy)
      if (kind[i] === 1) {
        if (side && rho[i] < 0.95) irisModel.add(img.r[i], img.g[i], img.b[i])
        continue
      }
      if (kind[i]) continue
      const d = ellipseDistance(iris, x, y)
      if (d >= 1.05 && d <= 1.2 && Math.abs(dy) <= 0.27 * Math.hypot(dx, dy)) {
        scl.push(Math.min(img.r[i], img.g[i], img.b[i]))
      }
    }
  }
  // Oogwit: licht en vrijwel kleurloos. Dat mag nooit voor huid doorgaan.
  // (Oogwit in de schaduw of met een warme tint is op kleur niet van huid te
  // onderscheiden; daarvoor dient de randcontrole verderop.)
  const sclRef = scl.length >= 30 ? quantile(Float32Array.from(scl).sort(), 0.9) : Infinity
  const scleraLike = (r: number, g: number, b: number) => {
    const mn = Math.min(r, g, b)
    const mx = Math.max(r, g, b)
    return mn >= 0.8 * sclRef && mx - mn <= 0.2 * mx
  }
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const i = y * w + x
      if (kind[i]) continue
      const dx = x - iris.cx
      const dy = y - iris.cy
      if (Math.abs(dx) > 0.8 * Math.hypot(dx, dy)) continue
      const d = ellipseDistance(iris, x, y)
      if (d < OUT_NEAR || d > OUT_FAR) continue
      if (scleraLike(img.r[i], img.g[i], img.b[i])) continue
      outModel[dy < 0 ? 0 : 1].add(img.r[i], img.g[i], img.b[i])
    }
  }
  irisModel.finish()
  const minOut = Math.max(60, 0.02 * R * R)
  const haveOut = outModel.map((m) => m.n >= minOut)
  for (const m of outModel) m.finish()

  // --- afwijkende pixels ---
  // Huid (met een model van de huid buiten de cirkel): komt daar duidelijk
  // vaker voor dan op de zijkanten van de iris.
  // Zonder model (de iris loopt tot de rand van de foto): huidkleurig (rood >
  // groen > blauw) en roder of lichter dan de iris op deze afstand.
  // Donker: veel donkerder dan de iris (wimper, schaduw); telt voor noch tegen.
  // Iris: een kleur die op de zijkanten van de iris gewoon voorkomt, en niet
  // lichter dan de iris op deze afstand van het midden gewoonlijk is. Alleen
  // dat telt als bewijs TEGEN een ooglid; al het andere (wimper, schaduw,
  // reflectie, de natte rand van het ooglid) zegt niets.
  const hiRaw = new Uint8Array(n)
  const lo = new Uint8Array(n)
  const plainIris = new Uint8Array(n)
  for (let y = y0; y <= y1; y++) {
    const half = y < iris.cy ? 0 : 1
    const model = haveOut[half] ? outModel[half] : haveOut[1 - half] ? outModel[1 - half] : null
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x
      if (kind[i] === 2 || rho[i] > EDGE_OUT) continue
      const k = Math.min(BINS - 1, (rho[i] * BINS) | 0)
      const r = img.r[i]
      const g = img.g[i]
      const b = img.b[i]
      const lum = (r + g + b) / 3
      // Lichter dan de iris op deze afstand van het midden ooit is?
      const bright = r > hiThr[k * 3] || g > hiThr[k * 3 + 1] || b > hiThr[k * 3 + 2]
      const pi = irisModel.at(r, g, b)
      let skin = false
      if (lum > DARK && !scleraLike(r, g, b)) {
        if (model) {
          const po = model.at(r, g, b)
          skin = po > OUT_MIN && po > (bright ? 1 : OUT_RATIO) * pi
        } else {
          const red = redness(r, g, b)
          skin = red > SKIN_RED && r > g * 1.04 && g >= b * 0.95 && (red > redThr[k] || bright)
        }
      }
      if (skin) hiRaw[i] = 1
      else if (kind[i] === 1 && lum < loThr[k]) lo[i] = 1
      else if (kind[i] === 1 && pi > IRIS_MIN && r <= midThr[k * 3] && g <= midThr[k * 3 + 1] && b <= midThr[k * 3 + 2]) plainIris[i] = 1
    }
  }
  // Losse spikkels weg: meerderheid in een venster van 5 x 5.
  const hi = new Uint8Array(n)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x
      if (kind[i] === 2 || rho[i] > EDGE_OUT) continue
      let cnt = 0
      let tot = 0
      for (let yy = Math.max(y0, y - 2); yy <= Math.min(y1, y + 2); yy++) {
        for (let xx = Math.max(x0, x - 2); xx <= Math.min(x1, x + 2); xx++) {
          const j = yy * w + xx
          if (kind[j] === 2 || rho[j] > EDGE_OUT) continue
          tot++
          cnt += hiRaw[j]
        }
      }
      if (cnt * 2 > tot) hi[i] = 1
    }
  }

  if (debug) {
    debug.cls = new Uint8Array(n)
    debug.lidPoints = []
    for (let i = 0; i < n; i++) debug.cls[i] = hi[i] ? 1 : kind[i] === 3 ? 3 : lo[i] ? 2 : kind[i] === 1 && !plainIris[i] ? 4 : 0
  }

  // --- ooglidranden ---
  const minRun = Math.max(2, Math.round(0.03 * R))
  const maxGap = Math.max(2, Math.round(0.08 * R))
  const pad = Math.max(1, PAD * R)
  const alpha = new Float32Array(n)
  const dCol = Math.max(2, 0.02 * R)
  const snapBack = Math.round(0.02 * R)
  const snapReach = Math.round(0.1 * R)

  for (const upper of [true, false]) {
    const us: number[] = []
    const ys: number[] = []
    // Gewicht per kolom: hoe meer bewijs, hoe zwaarder het punt telt.
    const ws: number[] = []
    const dir = upper ? 1 : -1
    for (let x = Math.max(x0, Math.ceil(iris.cx - 0.97 * R)); x <= Math.min(x1, Math.floor(iris.cx + 0.97 * R)); x++) {
      let y = upper ? y0 : y1
      // Naar de rand van de iris lopen.
      while (y >= y0 && y <= y1 && rho[y * w + x] >= 0.985) y += dir
      const yRim = y
      // Een ooglid komt van buiten en is een aaneengesloten stuk huid: we
      // lopen van de rand naar het midden zolang we huid zien. Wimpers en
      // schaduwlijntjes (smal) breken de rand niet af; gewone iris telt tegen,
      // en na een breder stuk zonder huid houdt het ooglid op.
      let score = 0
      let best = 0
      let last = -1
      let gap = 0
      for (; y >= y0 && y <= y1 && (upper ? y < iris.cy : y > iris.cy); y += dir) {
        const i = y * w + x
        if (kind[i] === 2) break
        if (hi[i]) {
          score += 1
          gap = 0
        } else {
          if (plainIris[i]) score -= 1.5
          if (++gap > maxGap) break
        }
        if (score > best) {
          best = score
          last = y
        }
      }
      // Een ooglid heeft een RAND, en waar het de iris afdekt is de rand van
      // de iris zelf juist niet te zien. Is in deze kolom de rand van de iris
      // (dwars op de cirkel) duidelijker dan de overgang bij het gevonden
      // punt, dan is de "huid" hier de mengkleur van iris en oogwit op de
      // rand, of een iris die de huid weerspiegelt.
      if (best >= minRun && Math.abs(last - yRim) >= 2.5 * dCol) {
        // De kleur zegt ongeveer waar het ooglid ophoudt; de rand zelf is de
        // sterkste overgang daar vlakbij. (De natte rand van het ooglid heeft
        // vaak een andere kleur dan de huid erboven.)
        let eLid = 0
        let yEdge = last
        for (let k = -snapBack; k <= snapReach; k++) {
          const yy = last + dir * k
          if (yy < y0 + 1 || yy > y1 - 1 || (upper ? yy >= iris.cy : yy <= iris.cy)) break
          const kd = kind[yy * w + x]
          if (kd === 2 || (kd === 3 && !hi[yy * w + x])) break
          const e = contrast(img, x, yy - dir * dCol, x, yy + dir * dCol)
          if (e > eLid * (k > 0 ? 1.15 : 1)) {
            eLid = e
            yEdge = yy
          }
        }
        const nx = (x - iris.cx) / R
        const ny = (yRim - iris.cy) / R
        const eArc = contrast(img, x + nx * dCol * 1.5, yRim + ny * dCol * 1.5, x - nx * dCol * 1.5, yRim - ny * dCol * 1.5)
        if (eLid < EDGE_RATIO * eArc) best = 0
        last = yEdge
        // Ligt het punt zelf in de randstrook (aan de zijkant loopt een kolom
        // een heel eind langs de rand), dan ook daar: is de rand van de iris
        // op die plek te zien, dan ligt er geen ooglid.
        const pr = rho[last * w + x]
        if (best > 0 && pr > 0.85 && pr < 1) {
          const px = iris.cx + (x - iris.cx) / pr
          const py = iris.cy + (last - iris.cy) / pr
          const mx = (px - iris.cx) / R
          const my = (py - iris.cy) / R
          const eHere = contrast(img, px + mx * dCol * 1.5, py + my * dCol * 1.5, px - mx * dCol * 1.5, py - my * dCol * 1.5)
          if (eLid < EDGE_RATIO * eHere) best = 0
        }
      } else best = 0
      if (best >= minRun) {
        us.push((x - iris.cx) / R)
        ys.push(last)
        ws.push(Math.min(1, best / (0.1 * R)))
        debug?.lidPoints?.push(x, last)
      }
    }
    // Meerdere bogen proberen (vrij, en met een paar vaste krommingen): een
    // rij verkeerde punten aan een zijkant kan de vrije boog scheef trekken.
    // De boog die de meeste huid en de minste gewone iris afdekt wint.
    let lid: Lid | null = null
    let lidScore = 0
    let covered = 0
    let plain = 0
    const sgn = upper ? 1 : -1
    for (const cFixed of [undefined, 0, 0.1 * R * sgn, 0.2 * R * sgn, 0.3 * R * sgn]) {
      const cand: Lid | null = fitLid(us, ys, ws, R, upper, cFixed)
      if (!cand) continue
      let cov = 0
      let pl = 0
      let sk = 0
      for (let x = x0; x <= x1; x++) {
        const u = (x - iris.cx) / R
        if (u < -1 || u > 1) continue
        const yl: number = cand.a + cand.b * u + cand.c * u * u + dir * pad
        const ya2 = upper ? y0 : Math.max(y0, Math.ceil(yl))
        const yb2 = upper ? Math.min(y1, Math.floor(yl)) : y1
        for (let y = ya2; y <= yb2; y++) {
          const i = y * w + x
          if (!kind[i] || kind[i] === 2 || rho[i] > 0.97) continue
          cov++
          if (hi[i]) sk++
          else if (plainIris[i]) pl++
        }
      }
      const score = sk - 2 * pl
      if (!lid || score > lidScore) {
        lid = cand
        lidScore = score
        covered = cov
        plain = pl
      }
    }
    if (!lid) continue
    const lidAt = (x: number) => {
      const u = Math.max(-1.4, Math.min(1.4, (x - iris.cx) / R))
      return lid.a + lid.b * u + lid.c * u * u + dir * pad
    }
    // Controle: wat de boog binnen de iris afdekt moet vooral huid zijn. Dekt
    // hij veel gewone iris af, dan was het geen ooglid.
    if (plain > 0.3 * covered) continue
    // Controle: een ooglid heeft een RAND. Over de boog heen verandert het
    // beeld (huid -> iris), en waar het ooglid de iris afdekt is de rand van
    // de iris zelf juist NIET te zien. Is het andersom (rand van de iris wel
    // zichtbaar, geen overgang bij de boog), dan kijken we naar een iris die
    // bovenaan de huid weerspiegelt of in de schaduw ligt, niet naar een ooglid.
    const d = Math.max(2, 0.035 * R)
    const eLid: number[] = []
    const eArc: number[] = []
    for (let x = Math.max(x0, Math.ceil(iris.cx - 0.9 * R)); x <= Math.min(x1, Math.floor(iris.cx + 0.9 * R)); x++) {
      const yl = lidAt(x)
      const dxr = (x - iris.cx) / iris.rx
      const yArc = iris.cy - dir * iris.ry * Math.sqrt(Math.max(0, 1 - dxr * dxr))
      if ((yl - yArc) * dir < 2.5 * d) continue
      eLid.push(contrast(img, x, yl - dir * (pad + d), x, yl + dir * d))
      // Dwars op de cirkel: van net buiten naar net binnen.
      const nx = (x - iris.cx) / R
      const ny = (yArc - iris.cy) / R
      eArc.push(contrast(img, x + nx * d, yArc + ny * d, x - nx * d, yArc - ny * d))
    }
    // (punten, overgang bij de boog, overgang bij de irisrand, aandeel gewone iris onder de boog)
    if (debug) (debug.notes ??= {})[upper ? 'boven' : 'onder'] = [us.length, median(eLid), median(eArc), plain / Math.max(1, covered)]
    if (eLid.length >= 5 && (median(eLid) < EDGE_MIN || median(eLid) < EDGE_RATIO * median(eArc))) continue
    // Het masker: alles voorbij de boog, met een zachte, gladde rand.
    for (let x = 0; x < w; x++) {
      const yl = lidAt(x)
      if (upper) {
        const end = Math.min(h - 1, Math.ceil(yl + FEATHER))
        for (let y = 0; y <= end; y++) {
          const a = 0.5 + (yl - y) / (2 * FEATHER)
          const i = y * w + x
          if (a > alpha[i]) alpha[i] = a
        }
      } else {
        const start = Math.max(0, Math.floor(yl - FEATHER))
        for (let y = start; y < h; y++) {
          const a = 0.5 + (y - yl) / (2 * FEATHER)
          const i = y * w + x
          if (a > alpha[i]) alpha[i] = a
        }
      }
    }
  }

  for (let i = 0; i < n; i++) mask[i] = alpha[i] >= 1 ? 255 : Math.round(alpha[i] * 255)
  return { width: w, height: h, data: mask }
}
