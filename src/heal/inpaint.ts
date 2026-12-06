// Reflecties wegwerken in een iris: het gat wordt opgevuld in poolcoordinaten
// rond het midden van de pupil, zodat de vezels (die van de pupil naar buiten
// lopen) netjes doorlopen en de pupilrand rond blijft.
//
// De opvulling bestaat uit lagen, elk uit de omgeving van het gat gehaald:
//   1. basis    - toon en kleur per "ring" (zelfde afstand tot de pupil),
//                 overgenomen van links en rechts van het gat. Hierin zitten de
//                 pupilrand, de kraag en de donkere buitenrand.
//   2. vezels   - de structuur die langs de straal doorloopt, doorgetrokken van
//                 de binnen- en buitenkant van het gat, met behoud van contrast.
//   3. textuur  - fijne structuur, overgenomen van een stukje iris ernaast op
//                 dezelfde ring.
//   4. korrel   - ruis die bij het terugrekenen verloren gaat, aangevuld tot het
//                 niveau van de omgeving.
//
// Dit bestand gebruikt geen browserfuncties en draait dus ook in een worker en
// in de tests.

import type { Ellipse, Raster } from '../core/types'

export interface EyeGeometry {
  iris: Ellipse
  pupil: Ellipse
}

/** Een masker met een plaats in de foto. 255 = dit moet hersteld worden. */
export interface RegionMask {
  x: number
  y: number
  width: number
  height: number
  data: Uint8Array
}

/** Een herstelstukje: RGBA-raster met zachte alpha, linkerbovenhoek op (x, y). */
/**
 * Gebied dat niet als voorbeeld mag dienen (ooglid, wimpers), eventueel op
 * lagere resolutie: fotopixel (px, py) hoort bij cel ((px - x) / scale, (py - y) / scale).
 */
export interface ExcludeMask {
  x: number
  y: number
  width: number
  height: number
  scale: number
  data: Uint8Array
}

export interface HealResult {
  x: number
  y: number
  raster: Raster
}

const TAU = Math.PI * 2
/**
 * Het poolbeeld draagt alleen toon, verloop en maskers (de structuur komt
 * rechtstreeks uit de foto); bij een heel groot gat mag het dus grover zijn.
 */
const MAX_POLAR_PIXELS = 3_500_000
const MAX_POLAR_PIXELS_SMALL = 1_600_000
/** Halve breedte (radialen) van het venster waarover toon en kleur per ring worden gemiddeld. */
const BASE_ANGLE = 0.14
const MAX_BASE_ANGLE = 0.6
/**
 * Er wordt gerekend met de logaritme van de helderheid: een donkere vezel is
 * dan "de basis maal een factor" en houdt zijn kleur, in plaats van te
 * verkleuren. De kleine optelling houdt de ruis in de pupil klein.
 */
const LOG_EPS = 0.08
const LOG_MIN = Math.log(LOG_EPS)
const LOG_MAX = Math.log(1 + LOG_EPS)

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function wrapPi(a: number): number {
  while (a > Math.PI) a -= TAU
  while (a < -Math.PI) a += TAU
  return a
}

function mulberry(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------------------------------------------------------------------------
// Meetkunde: afstand van het pupilmidden tot de pupilrand en de irisrand langs
// een richting. Daarmee wordt de straal "genormaliseerd": de pupilrand en de
// irisrand worden rechte lijnen in het poolbeeld, ook als de pupil niet precies
// in het midden van de iris ligt.
// ---------------------------------------------------------------------------

export function makeRadii(geom: EyeGeometry) {
  const { pupil, iris } = geom
  const prx = Math.max(1, pupil.rx)
  const pry = Math.max(1, pupil.ry)
  const irx = Math.max(2, iris.rx)
  const iry = Math.max(2, iris.ry)
  const pc = Math.cos(-pupil.rotation)
  const ps = Math.sin(-pupil.rotation)
  const ic = Math.cos(-iris.rotation)
  const is = Math.sin(-iris.rotation)
  const ox = pupil.cx - iris.cx
  const oy = pupil.cy - iris.cy
  const p0x = (ox * ic - oy * is) / irx
  const p0y = (ox * is + oy * ic) / iry
  const p0sq = p0x * p0x + p0y * p0y
  const irisMean = (irx + iry) / 2
  return {
    /** Straal van de pupil in richting (ux, uy). */
    pupil(ux: number, uy: number): number {
      const lx = (ux * pc - uy * ps) / prx
      const ly = (ux * ps + uy * pc) / pry
      return 1 / Math.max(1e-6, Math.sqrt(lx * lx + ly * ly))
    },
    /** Breedte van de irisring (irisrand min pupilrand) in richting (ux, uy). */
    gap(ux: number, uy: number, rp: number): number {
      const dx = (ux * ic - uy * is) / irx
      const dy = (ux * is + uy * ic) / iry
      const dd = dx * dx + dy * dy
      const pd = p0x * dx + p0y * dy
      const disc = pd * pd - dd * (p0sq - 1)
      const ri = disc > 0 ? (-pd + Math.sqrt(disc)) / dd : irisMean
      return Math.max(ri - rp, 0.15 * rp + 4)
    },
  }
}

// ---------------------------------------------------------------------------
// Bouwstenen op een raster van cols x rows
// ---------------------------------------------------------------------------

/** Som over een venster van 2r+1 langs de rijen (horizontaal), op zijn plaats. */
function boxRows(a: Float32Array, cols: number, rows: number, r: number) {
  const tmp = new Float32Array(cols)
  for (let v = 0; v < rows; v++) {
    const o = v * cols
    let sum = 0
    for (let j = 0; j < Math.min(r, cols); j++) sum += a[o + j]
    for (let j = 0; j < cols; j++) {
      if (j + r < cols) sum += a[o + j + r]
      if (j - r - 1 >= 0) sum -= a[o + j - r - 1]
      tmp[j] = sum
    }
    a.set(tmp, o)
  }
}

/** Som over een venster van 2r+1 langs de kolommen (verticaal), op zijn plaats. */
function boxCols(a: Float32Array, cols: number, rows: number, r: number) {
  const acc = new Float32Array(cols)
  const out = new Float32Array(a.length)
  for (let v = 0; v < Math.min(r, rows); v++) {
    const o = v * cols
    for (let j = 0; j < cols; j++) acc[j] += a[o + j]
  }
  for (let v = 0; v < rows; v++) {
    if (v + r < rows) {
      const o = (v + r) * cols
      for (let j = 0; j < cols; j++) acc[j] += a[o + j]
    }
    if (v - r - 1 >= 0) {
      const o = (v - r - 1) * cols
      for (let j = 0; j < cols; j++) acc[j] -= a[o + j]
    }
    out.set(acc, v * cols)
  }
  a.set(out)
}

/**
 * Gemiddelde per ring (langs de rijen) over de bekende pixels in een breed
 * venster, ook uitgerekend IN het gat: daar is het het gemiddelde van wat er
 * links en rechts van het gat op dezelfde ring ligt. Waar te weinig bekende
 * pixels binnen bereik liggen, wordt rechtlijnig doorgetrokken.
 */
function ringMean(val: Float32Array, K: Uint8Array, cols: number, rows: number, r: number): Float32Array {
  const n = val.length
  const num = new Float32Array(n)
  const den = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (K[i]) {
      num[i] = val[i]
      den[i] = 1
    }
  }
  boxRows(num, cols, rows, r)
  boxRows(num, cols, rows, r)
  boxRows(den, cols, rows, r)
  boxRows(den, cols, rows, r)
  const minDen = 0.04 * (2 * r + 1) * (2 * r + 1)
  const valid = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (den[i] >= minDen) {
      num[i] /= den[i]
      valid[i] = 1
    } else {
      num[i] = 0
    }
  }
  fillRuns(num, valid, cols, rows)
  return num
}

/**
 * Vul de onbekende pixels van `L`: per rij rechtlijnig tussen de bekende
 * waarden links en rechts van het gat (zelfde afstand tot de pupil). Rijen
 * zonder bekende pixels worden daarna per kolom gevuld.
 */
function fillRuns(L: Float32Array, K: Uint8Array, cols: number, rows: number) {
  const F = K.slice()
  for (let v = 0; v < rows; v++) {
    const o = v * cols
    let j = 0
    while (j < cols) {
      if (K[o + j]) {
        j++
        continue
      }
      const a = j
      while (j < cols && !K[o + j]) j++
      const b = j - 1
      const hasL = a > 0
      const hasR = j < cols
      if (!hasL && !hasR) continue
      const lv = hasL ? L[o + a - 1] : L[o + b + 1]
      const rv = hasR ? L[o + b + 1] : lv
      const span = b - a + 2
      for (let k = a; k <= b; k++) {
        const w = (k - a + 1) / span
        L[o + k] = lv + (rv - lv) * w
        F[o + k] = 1
      }
    }
  }
  for (let j = 0; j < cols; j++) {
    let v = 0
    while (v < rows) {
      if (F[v * cols + j]) {
        v++
        continue
      }
      const a = v
      while (v < rows && !F[v * cols + j]) v++
      const b = v - 1
      const hasT = a > 0
      const hasB = v < rows
      const tv = hasT ? L[(a - 1) * cols + j] : hasB ? L[(b + 1) * cols + j] : 0
      const bv = hasB ? L[(b + 1) * cols + j] : tv
      const span = b - a + 2
      for (let k = a; k <= b; k++) {
        const w = (k - a + 1) / span
        L[k * cols + j] = tv + (bv - tv) * w
      }
    }
  }
}

function dilateBox(U: Uint8Array, w: number, h: number, r: number) {
  const tmp = new Uint8Array(U.length)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let count = 0
    for (let x = 0; x < Math.min(r, w); x++) count += U[o + x]
    for (let x = 0; x < w; x++) {
      if (x + r < w) count += U[o + x + r]
      if (x - r - 1 >= 0) count -= U[o + x - r - 1]
      tmp[o + x] = count > 0 ? 1 : 0
    }
  }
  const acc = new Int32Array(w)
  for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) acc[x] += tmp[y * w + x]
  for (let y = 0; y < h; y++) {
    if (y + r < h) for (let x = 0; x < w; x++) acc[x] += tmp[(y + r) * w + x]
    if (y - r - 1 >= 0) for (let x = 0; x < w; x++) acc[x] -= tmp[(y - r - 1) * w + x]
    for (let x = 0; x < w; x++) U[y * w + x] = acc[x] > 0 ? 1 : 0
  }
}

// ---------------------------------------------------------------------------
// Glad invullen ("vlies"): onbekende pixels krijgen een vloeiend verloop
// tussen de bekende waarden rondom, van grof naar fijn.
// ---------------------------------------------------------------------------

function pullPush(val: Float32Array, known: Uint8Array, w: number, h: number) {
  if (w <= 1 && h <= 1) return
  const cw = (w + 1) >> 1
  const ch = (h + 1) >> 1
  const cv = new Float32Array(cw * ch)
  const ck = new Uint8Array(cw * ch)
  let missing = false
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      let s = 0
      let n = 0
      for (let dy = 0; dy < 2; dy++) {
        const yy = 2 * y + dy
        if (yy >= h) continue
        for (let dx = 0; dx < 2; dx++) {
          const xx = 2 * x + dx
          if (xx >= w) continue
          const i = yy * w + xx
          if (known[i]) {
            s += val[i]
            n++
          } else {
            missing = true
          }
        }
      }
      if (n) {
        cv[y * cw + x] = s / n
        ck[y * cw + x] = 1
      }
    }
  }
  if (!missing) return
  pullPush(cv, ck, cw, ch)
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(ch - 1, (y + 0.5) / 2 - 0.5))
    const y0 = Math.min(ch - 2 < 0 ? 0 : ch - 2, Math.floor(fy))
    const y1 = Math.min(ch - 1, y0 + 1)
    const ty = fy - y0
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (known[i]) continue
      const fx = Math.max(0, Math.min(cw - 1, (x + 0.5) / 2 - 0.5))
      const x0 = Math.min(cw - 2 < 0 ? 0 : cw - 2, Math.floor(fx))
      const x1 = Math.min(cw - 1, x0 + 1)
      const tx = fx - x0
      const a = cv[y0 * cw + x0] + (cv[y0 * cw + x1] - cv[y0 * cw + x0]) * tx
      const b = cv[y1 * cw + x0] + (cv[y1 * cw + x1] - cv[y1 * cw + x0]) * tx
      val[i] = a + (b - a) * ty
    }
  }
}

/** Vervagen (twee keer een blok van 2r+1), met correcte randen. */
function blurAll(a: Float32Array, cols: number, rows: number, r: number, norm: Float32Array) {
  boxRows(a, cols, rows, r)
  boxCols(a, cols, rows, r)
  boxRows(a, cols, rows, r)
  boxCols(a, cols, rows, r)
  for (let i = 0; i < a.length; i++) a[i] /= norm[i]
}

/** Breedte (fotopixels) van de overgang tussen de structuur van links en die van rechts. */
const SEAM_PX = 16
/** Hoeveel de structuur van een voorbeeld hoogstens verzwakt of versterkt wordt. */
/** Zo ver (in log-kleurverhouding) mag een voorbeeld minstens van de kleur van zijn ring af liggen. */
const TISSUE_TOL = 0.22
const K_TILE = 24
/** Zo veel donkerder (in log-helderheid) dan de ring geldt als schaduw. */
const DIM_LOG = 0.6
const GAIN_MIN = 0.3
const GAIN_MAX = 1.3

// ---------------------------------------------------------------------------
// Hoofdfunctie
// ---------------------------------------------------------------------------

interface Ctx {
  src: Raster
  geom: EyeGeometry
  R: number
  feather: number
  /** Het gebied dat opnieuw gevuld wordt (masker plus zachte rand), als rechthoek in de foto. */
  ux: number
  uy: number
  uw: number
  uh: number
  U: Uint8Array
  /** U, een pixel ruimer. */
  Ud: Uint8Array
  labels: Int32Array
  /** Vervaagde U, voor de zachte rand. */
  soft: Float32Array
  /** Pixels die niet als voorbeeld mogen dienen (ooglid, wimpers). */
  excluded: ((x: number, y: number) => boolean) | null
  tissue: Tissue | null
}

/**
 * De kleursoort van het irisweefsel per ring, gemeten over de hele iris rond.
 * Daarmee valt wat duidelijk geen iris is (ooglid, oogwit dat binnen de
 * iriscirkel valt) af als voorbeeld, ook als er geen masker van ooglid en
 * wimpers is meegegeven.
 */
interface Tissue {
  /** Middelste kleursoort per ring: log rood - log groen, log blauw - log groen. */
  a: Float32Array
  b: Float32Array
  /** Hoe ver een punt daarvan af mag liggen. */
  tol: Float32Array
}

const TISSUE_RINGS = 32
const TISSUE_ANGLES = 360

function measureTissue(src: Raster, geom: EyeGeometry, skip: (x: number, y: number) => boolean): Tissue | null {
  const radii = makeRadii(geom)
  const sd = src.data
  const a = new Float32Array(TISSUE_RINGS)
  const b = new Float32Array(TISSUE_RINGS)
  const tol = new Float32Array(TISSUE_RINGS).fill(Infinity)
  const va = new Float32Array(TISSUE_ANGLES)
  const vb = new Float32Array(TISSUE_ANGLES)
  const dev = new Float32Array(TISSUE_ANGLES)
  let rings = 0
  for (let q = 0; q < TISSUE_RINGS; q++) {
    const u = (q + 0.5) / TISSUE_RINGS
    let n = 0
    for (let k = 0; k < TISSUE_ANGLES; k++) {
      const th = (k / TISSUE_ANGLES) * TAU
      const ux = Math.cos(th)
      const uy = Math.sin(th)
      const rp = radii.pupil(ux, uy)
      const t = rp + u * radii.gap(ux, uy, rp)
      const x = Math.round(geom.pupil.cx + t * ux)
      const y = Math.round(geom.pupil.cy + t * uy)
      if (x < 1 || y < 1 || x >= src.width - 1 || y >= src.height - 1 || skip(x, y)) continue
      let r = 0
      let g = 0
      let bl = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const i = ((y + dy) * src.width + x + dx) * 4
          r += sd[i]
          g += sd[i + 1]
          bl += sd[i + 2]
        }
      }
      const lg = Math.log(g / (9 * 65535) + LOG_EPS)
      va[n] = Math.log(r / (9 * 65535) + LOG_EPS) - lg
      vb[n] = Math.log(bl / (9 * 65535) + LOG_EPS) - lg
      n++
    }
    if (n < TISSUE_ANGLES / 4) continue
    const ma = va.slice(0, n).sort()[n >> 1]
    const mb = vb.slice(0, n).sort()[n >> 1]
    for (let k = 0; k < n; k++) dev[k] = Math.hypot(va[k] - ma, vb[k] - mb)
    const sorted = dev.slice(0, n).sort()
    a[q] = ma
    b[q] = mb
    // Ruim: alleen wat echt een andere kleur heeft valt af.
    tol[q] = Math.max(TISSUE_TOL, 3.5 * sorted[n >> 1])
    rings++
  }
  return rings ? { a, b, tol } : null
}

interface Component {
  id: number
  x0: number
  y0: number
  x1: number
  y1: number
}

/**
 * Herstel alle gemaskeerde plekken. Geeft per aaneengesloten plek een stukje
 * terug dat over de foto gelegd kan worden. `src` moet de foto zijn met de
 * eerdere herstelstukjes er al overheen.
 */
/** Alleen voor onderzoek: welke lagen meedoen (1 = vezels, 2 = textuur, 4 = korrel). */
export const healDebug = { layers: 7 }

export function healMask(src: Raster, geom: EyeGeometry, mask: RegionMask, exclude?: ExcludeMask): HealResult[] {
  const R = Math.max(8, (geom.iris.rx + geom.iris.ry) / 2)
  const feather = clampInt(Math.round(R * 0.01) + 2, 4, 14)

  // Krappe omlijsting van het masker, binnen de foto.
  let mx0 = Infinity
  let my0 = Infinity
  let mx1 = -Infinity
  let my1 = -Infinity
  for (let y = 0; y < mask.height; y++) {
    const py = y + mask.y
    if (py < 0 || py >= src.height) continue
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[y * mask.width + x] < 128) continue
      const px = x + mask.x
      if (px < 0 || px >= src.width) continue
      if (px < mx0) mx0 = px
      if (px > mx1) mx1 = px
      if (py < my0) my0 = py
      if (py > my1) my1 = py
    }
  }
  if (mx1 < mx0) return []

  const pad = feather * 2 + 2
  const ux = Math.max(0, mx0 - pad)
  const uy = Math.max(0, my0 - pad)
  const uw = Math.min(src.width - 1, mx1 + pad) - ux + 1
  const uh = Math.min(src.height - 1, my1 + pad) - uy + 1
  const U = new Uint8Array(uw * uh)
  for (let y = my0; y <= my1; y++) {
    for (let x = mx0; x <= mx1; x++) {
      if (mask.data[(y - mask.y) * mask.width + (x - mask.x)] >= 128) U[(y - uy) * uw + (x - ux)] = 1
    }
  }
  dilateBox(U, uw, uh, feather)

  // Zachte rand: 0 op de rand van U, 1 vanaf `feather` pixels naar binnen.
  const soft = new Float32Array(uw * uh)
  for (let i = 0; i < soft.length; i++) soft[i] = U[i]
  boxRows(soft, uw, uh, feather)
  boxCols(soft, uw, uh, feather)
  const area = (2 * feather + 1) * (2 * feather + 1)
  for (let i = 0; i < soft.length; i++) {
    const a = Math.min(1, Math.max(0, (soft[i] / area - 0.5) * 2))
    soft[i] = U[i] ? a * a * (3 - 2 * a) : 0
  }

  // Aaneengesloten plekken.
  const labels = new Int32Array(uw * uh)
  const comps: Component[] = []
  const stack: number[] = []
  for (let start = 0; start < U.length; start++) {
    if (!U[start] || labels[start]) continue
    const id = comps.length + 1
    const c: Component = { id, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
    labels[start] = id
    stack.push(start)
    while (stack.length) {
      const i = stack.pop()!
      const x = i % uw
      const y = (i - x) / uw
      if (x < c.x0) c.x0 = x
      if (x > c.x1) c.x1 = x
      if (y < c.y0) c.y0 = y
      if (y > c.y1) c.y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= uh) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= uw) continue
          const k = yy * uw + xx
          if (U[k] && !labels[k]) {
            labels[k] = id
            stack.push(k)
          }
        }
      }
    }
    comps.push(c)
  }

  const excluded = exclude
    ? (x: number, y: number): boolean => {
        const ex = Math.floor((x - exclude.x) / exclude.scale)
        const ey = Math.floor((y - exclude.y) / exclude.scale)
        return ex >= 0 && ey >= 0 && ex < exclude.width && ey < exclude.height && exclude.data[ey * exclude.width + ex] > 127
      }
    : null
  const Ud = U.slice()
  dilateBox(Ud, uw, uh, 1)
  const tissue = measureTissue(src, geom, (x, y) => {
    const lx = x - ux
    const ly = y - uy
    return (lx >= 0 && ly >= 0 && lx < uw && ly < uh && Ud[ly * uw + lx] === 1) || (excluded !== null && excluded(x, y))
  })
  const ctx: Ctx = { src, geom, R, feather, ux, uy, uw, uh, U, Ud, labels, soft, excluded, tissue }
  const out: HealResult[] = []
  for (const c of comps) {
    const res = healComponent(ctx, c)
    if (res) out.push(res)
  }
  return out
}

function healComponent(ctx: Ctx, comp: Component): HealResult | null {
  const { src, geom, R, ux, uy, uw, uh, Ud, labels, soft, excluded, tissue } = ctx
  const sw = src.width
  const sh = src.height
  const sd = src.data
  const pcx = geom.pupil.cx
  const pcy = geom.pupil.cy
  const radii = makeRadii(geom)

  // Omlijsting van de plek in fotopixels.
  const bx0 = comp.x0 + ux
  const by0 = comp.y0 + uy
  const bx1 = comp.x1 + ux
  const by1 = comp.y1 + uy
  const bw = bx1 - bx0 + 1
  const bh = by1 - by0 + 1

  // --- 1. Bereik in hoek en straal -----------------------------------------
  let full = pcx >= bx0 - 2 && pcx <= bx1 + 2 && pcy >= by0 - 2 && pcy <= by1 + 2
  const thetaC = full ? 0 : Math.atan2((by0 + by1) / 2 - pcy, (bx0 + bx1) / 2 - pcx)
  let dMin = Infinity
  let dMax = -Infinity
  let tMax = 0
  let tMin = Infinity
  for (let y = comp.y0; y <= comp.y1; y++) {
    for (let x = comp.x0; x <= comp.x1; x++) {
      if (labels[y * uw + x] !== comp.id) continue
      const dx = x + ux - pcx
      const dy = y + uy - pcy
      const t = Math.hypot(dx, dy)
      if (t > tMax) tMax = t
      if (t < tMin) tMin = t
      if (!full) {
        const d = wrapPi(Math.atan2(dy, dx) - thetaC)
        if (d < dMin) dMin = d
        if (d > dMax) dMax = d
      }
    }
  }

  const wRho = clampInt(Math.round(R * 0.04), 6, 48)
  const mRho = wRho + 8

  let dTheta = 0
  let W = 0
  let rBase = 0
  let nHole = 0
  let mTheta = 0
  let cols = 0
  let thetaStart = 0
  let period = 0
  const estRows = Math.max(1, tMax - tMin) + 2 * mRho + 8 // schatting, alleen voor de begrenzing
  for (let attempt = 0, coarse = 1; attempt < 3; attempt++) {
    const tRef = Math.max(24, tMax + mRho)
    dTheta = coarse / tRef
    W = clampInt(Math.round(BASE_ANGLE / dTheta), 12, 160)
    if (!full) {
      nHole = Math.ceil((dMax - dMin) / dTheta) + 1
      // Het venster voor toon en kleur reikt aan weerszijden tot voorbij het gat.
      rBase = Math.min(Math.max(W, Math.ceil(nHole / 2) + 4), Math.round(MAX_BASE_ANGLE / dTheta))
      // Aan elke kant ruimte voor het hele gat in spiegelbeeld: daar komt de structuur vandaan.
      mTheta = Math.max(2 * rBase + 6, nHole + 16)
      cols = nHole + 2 * mTheta
      thetaStart = thetaC + dMin - mTheta * dTheta
      period = 0
      if (cols * dTheta >= TAU * 0.9) {
        full = true
        continue
      }
    } else {
      // Veelvoud van 16, zodat het rondlopen ook op de grovere niveaus klopt.
      period = Math.max(64, Math.ceil(TAU / dTheta / 16) * 16)
      dTheta = TAU / period
      W = clampInt(Math.round(BASE_ANGLE / dTheta), 12, 160)
      nHole = period
      // Breed venster: bij een gat over een groot deel van de ronde moet de toon
      // per ring over een flink stuk iris gemiddeld zijn, anders worden losse
      // vezels aan de rand van het gat als strepen de hele boog rond getrokken.
      rBase = Math.max(W, Math.min(period >> 3, Math.round(MAX_BASE_ANGLE / dTheta)))
      mTheta = period >> 1
      cols = period + 2 * mTheta
      thetaStart = -Math.PI - mTheta * dTheta
    }
    // Een gat over een groot deel van de ronde krijgt meer ruimte: anders wordt het poolbeeld te grof.
    const budget = full ? MAX_POLAR_PIXELS : MAX_POLAR_PIXELS_SMALL
    if (cols * estRows <= budget) break
    coarse *= (cols * estRows) / budget
  }

  const cs = new Float32Array(cols)
  const sn = new Float32Array(cols)
  const rpCol = new Float32Array(cols)
  const gapCol = new Float32Array(cols)
  let Rp = 0
  let Ri = 0
  for (let j = 0; j < cols; j++) {
    const th = thetaStart + j * dTheta
    cs[j] = Math.cos(th)
    sn[j] = Math.sin(th)
    rpCol[j] = radii.pupil(cs[j], sn[j])
    gapCol[j] = radii.gap(cs[j], sn[j], rpCol[j])
    if (rpCol[j] > Rp) Rp = rpCol[j]
    if (gapCol[j] > Ri) Ri = gapCol[j]
  }

  // Genormaliseerde straal s: 0 in het pupilmidden, Rp op de pupilrand,
  // Rp + Ri op de irisrand; ongeveer in pixels.
  const sOf = (dx: number, dy: number): number => {
    const t = Math.sqrt(dx * dx + dy * dy)
    if (t < 1e-6) return 0
    const rp = radii.pupil(dx / t, dy / t)
    if (t <= rp) return (t * Rp) / rp
    return Rp + ((t - rp) * Ri) / radii.gap(dx / t, dy / t, rp)
  }
  let sMin = Infinity
  let sMax = -Infinity
  for (let y = comp.y0; y <= comp.y1; y++) {
    for (let x = comp.x0; x <= comp.x1; x++) {
      if (labels[y * uw + x] !== comp.id) continue
      const s = sOf(x + ux - pcx, y + uy - pcy)
      if (s < sMin) sMin = s
      if (s > sMax) sMax = s
    }
  }
  const s0 = Math.max(0, Math.floor(sMin) - mRho)
  const rows = Math.ceil(sMax) + mRho - s0 + 1
  const N = cols * rows

  // --- 2. Foto omzetten naar het poolbeeld ---------------------------------
  const P = [new Float32Array(N), new Float32Array(N), new Float32Array(N)]
  const K = new Uint8Array(N)
  /** Te vullen: onbekend doordat het punt in (of vlak naast) het herstelgebied ligt. */
  const H = new Uint8Array(N)
  const nearU = (x: number, y: number): boolean => {
    const lx = x - ux
    const ly = y - uy
    return lx >= 0 && ly >= 0 && lx < uw && ly < uh && Ud[ly * uw + lx] === 1
  }
  const wx = new Float64Array(4)
  const wy = new Float64Array(4)
  const hv0 = Math.max(0, Math.floor(sMin) - s0 - 3)
  const hv1 = Math.min(rows - 1, Math.ceil(sMax) - s0 + 3)
  const hj0 = period > 0 ? mTheta : Math.max(0, mTheta - 3)
  const hj1 = period > 0 ? mTheta + period - 1 : Math.min(cols - 1, mTheta + nHole + 3)
  for (let v = 0; v < rows; v++) {
    const s = s0 + v
    for (let j = 0; j < cols; j++) {
      const t = s <= Rp ? (s * rpCol[j]) / Rp : rpCol[j] + ((s - Rp) * gapCol[j]) / Ri
      const x = pcx + t * cs[j]
      const y = pcy + t * sn[j]
      const x0 = Math.floor(x)
      const y0 = Math.floor(y)
      if (x0 < 0 || y0 < 0 || x0 + 1 >= sw || y0 + 1 >= sh) continue
      // Bicubisch: houdt fijne structuur en korrel scherper dan bilineair.
      cubicWeights(x - x0, wx)
      cubicWeights(y - y0, wy)
      let r = 0
      let g = 0
      let b = 0
      for (let m = 0; m < 4; m++) {
        let yy = y0 + m - 1
        yy = yy < 0 ? 0 : yy >= sh ? sh - 1 : yy
        const ro = yy * sw
        const wm = wy[m]
        for (let n = 0; n < 4; n++) {
          let xx = x0 + n - 1
          xx = xx < 0 ? 0 : xx >= sw ? sw - 1 : xx
          const q = (ro + xx) * 4
          const w = wx[n] * wm
          r += sd[q] * w
          g += sd[q + 1] * w
          b += sd[q + 2] * w
        }
      }
      const i = v * cols + j
      P[0][i] = Math.log((r < 0 ? 0 : r > 65535 ? 65535 : r) / 65535 + LOG_EPS)
      P[1][i] = Math.log((g < 0 ? 0 : g > 65535 ? 65535 : g) / 65535 + LOG_EPS)
      P[2][i] = Math.log((b < 0 ? 0 : b > 65535 ? 65535 : b) / 65535 + LOG_EPS)
      // Raakt een van de gebruikte fotopixels het herstelgebied, dan is dit punt onbekend.
      if (x0 + 2 >= ux && x0 - 1 < ux + uw && y0 + 2 >= uy && y0 - 1 < uy + uh) {
        if (nearU(x0, y0) || nearU(x0 + 1, y0) || nearU(x0, y0 + 1) || nearU(x0 + 1, y0 + 1)) {
          if (v >= hv0 && v <= hv1 && j >= hj0 && j <= hj1) H[i] = 1
          continue
        }
      }
      if (excluded && excluded(Math.round(x), Math.round(y))) continue
      K[i] = 1
    }
  }

  // Wat binnen de iris ligt maar duidelijk een andere kleur heeft dan het
  // weefsel op die ring (ooglid, oogwit), dient niet als voorbeeld.
  if (tissue) {
    const ca = new Float32Array(N)
    const cb = new Float32Array(N)
    const kn = new Float32Array(N)
    for (let i = 0; i < N; i++) {
      if (!K[i]) continue
      ca[i] = P[0][i] - P[1][i]
      cb[i] = P[2][i] - P[1][i]
      kn[i] = 1
    }
    for (const arr of [ca, cb, kn]) {
      boxRows(arr, cols, rows, 2)
      boxCols(arr, cols, rows, 2)
    }
    const drop = new Uint8Array(N)
    for (let v = 0; v < rows; v++) {
      const u = (s0 + v - Rp) / Ri
      if (u <= 0.04 || u >= 1) continue
      const q = Math.min(TISSUE_RINGS - 1, Math.floor(u * TISSUE_RINGS))
      const lim = tissue.tol[q]
      if (!(lim < Infinity)) continue
      const o = v * cols
      for (let j = 0; j < cols; j++) {
        const i = o + j
        if (K[i] && Math.hypot(ca[i] / kn[i] - tissue.a[q], cb[i] / kn[i] - tissue.b[q]) > lim) drop[i] = 1
      }
    }
    for (let i = 0; i < N; i++) if (drop[i]) K[i] = 0
  }

  // Bij een gat over een groot deel van de ronde: wat veel donkerder is dan
  // zijn ring (de schaduw van het ooglid, wimpers) is geen maat voor de toon
  // van het gat en geen voorbeeld voor de structuur. Het telt wel mee voor het
  // verloop vlak langs de rand, zodat het gat er zacht op aansluit.
  let dim: Uint8Array | null = null
  if (period > 0) {
    dim = new Uint8Array(N)
    const ys = new Float32Array(N)
    const kn = new Float32Array(N)
    for (let i = 0; i < N; i++) {
      if (!K[i]) continue
      ys[i] = (P[0][i] + P[1][i] + P[2][i]) / 3
      kn[i] = 1
    }
    for (const arr of [ys, kn]) {
      boxRows(arr, cols, rows, 2)
      boxCols(arr, cols, rows, 2)
    }
    const line = new Float32Array(period)
    for (let v = 0; v < rows; v++) {
      const u = (s0 + v - Rp) / Ri
      if (u <= 0.04 || u >= 1) continue
      const o = v * cols
      let m = 0
      for (let j = mTheta; j < mTheta + period; j++) if (K[o + j]) line[m++] = ys[o + j] / kn[o + j]
      if (m < 16) continue
      const lim = line.subarray(0, m).sort()[m >> 1] - DIM_LOG
      let nd = 0
      for (let j = 0; j < cols; j++) if (K[o + j] && ys[o + j] / kn[o + j] < lim) nd++
      // Is de halve ring zo donker, dan is "donker" hier gewoon.
      if (nd > 0.45 * (m * cols) / period) continue
      for (let j = 0; j < cols; j++) if (K[o + j] && ys[o + j] / kn[o + j] < lim) dim[o + j] = 1
    }
  }
  /** Bekend en bruikbaar als maat voor de toon. */
  let Kt = K
  if (dim) {
    Kt = K.slice()
    for (let i = 0; i < N; i++) if (dim[i]) Kt[i] = 0
  }

  // --- 3. Basis: toon en kleur per ring -------------------------------------
  // Hierin zitten de pupilrand, de kraag en de donkere buitenrand.
  const L: Float32Array[] = []
  for (let c = 0; c < 3; c++) L.push(ringMean(P[c], Kt, cols, rows, rBase))

  // --- 4. Verloop en structuur ----------------------------------------------
  // Wat de foto van de basis afwijkt, wordt gesplitst in een glad verloop
  // (licht en schaduw; over het gat heen vloeiend doorgetrokken vanaf alle
  // kanten, zodat de rand van het gat niet te zien is) en structuur (vezels,
  // holtes, korrel; nagemaakt uit echte iris ernaast).
  const rLow = Math.max(2, wRho >> 1)
  // Het verloop is glad: het wordt op een grover raster uitgerekend (blokjes
  // van f x f) en daarna vloeiend terug vergroot. Dat scheelt veel rekentijd.
  const f = rLow >= 12 ? 4 : rLow >= 6 ? 2 : 1
  const cw = Math.ceil(cols / f)
  const ch = Math.ceil(rows / f)
  const CN = cw * ch
  const rL = Math.max(1, Math.round(rLow / f))
  const rSeam = Math.max(1, Math.round(rLow / 2 / f))
  const box2 = (a: Float32Array, r: number) => {
    boxRows(a, cw, ch, r)
    boxCols(a, cw, ch, r)
    boxRows(a, cw, ch, r)
    boxCols(a, cw, ch, r)
  }
  const blockOf = new Int32Array(N)
  const cnt = new Float32Array(CN)
  const tot = new Float32Array(CN)
  for (let v = 0; v < rows; v++) {
    const bo = ((v / f) | 0) * cw
    for (let j = 0; j < cols; j++) {
      const i = v * cols + j
      const b = bo + ((j / f) | 0)
      blockOf[i] = b
      tot[b]++
      if (K[i]) cnt[b]++
    }
  }
  // Gewicht van de bekende pixels onder het filter, en waar dat genoeg is.
  const kw = cnt.slice()
  box2(kw, rL)
  box2(tot, rL)
  const KS = new Uint8Array(CN)
  for (let b = 0; b < CN; b++) if (cnt[b] > 0 && kw[b] > 0.3 * tot[b]) KS[b] = 1
  const normSeam = new Float32Array(CN).fill(1)
  box2(normSeam, rSeam)
  // Terug vergroten: per kolom en per rij de twee buren en hun gewicht.
  const upX0 = new Int32Array(cols)
  const upTx = new Float32Array(cols)
  for (let j = 0; j < cols; j++) {
    const fx = Math.max(0, Math.min(cw - 1, (j + 0.5) / f - 0.5))
    upX0[j] = Math.min(Math.max(0, cw - 2), Math.floor(fx))
    upTx[j] = cw > 1 ? fx - upX0[j] : 0
  }
  // Hoe diep elk punt in het gat ligt (in stappen vanaf bekende iris). Het
  // doorgetrokken verloop dooft daarmee uit: aan de rand sluit het precies
  // aan, diep in een groot gat telt alleen nog de toon van de ring. Zo trekt
  // een donkere holte of wimper aan de rand geen schaduw het hele gat door.
  const fade = new Float32Array(N).fill(1)
  {
    const INF = 1e9
    const dist = new Float32Array(N)
    for (let i = 0; i < N; i++) dist[i] = H[i] ? INF : 0
    for (let v = 0; v < rows; v++) {
      for (let j = 0; j < cols; j++) {
        const i = v * cols + j
        if (!dist[i]) continue
        let m = dist[i]
        if (j > 0 && dist[i - 1] + 1 < m) m = dist[i - 1] + 1
        if (v > 0 && dist[i - cols] + 1 < m) m = dist[i - cols] + 1
        if (v > 0 && j > 0 && dist[i - cols - 1] + 1.414 < m) m = dist[i - cols - 1] + 1.414
        if (v > 0 && j < cols - 1 && dist[i - cols + 1] + 1.414 < m) m = dist[i - cols + 1] + 1.414
        dist[i] = m
      }
    }
    for (let v = rows - 1; v >= 0; v--) {
      for (let j = cols - 1; j >= 0; j--) {
        const i = v * cols + j
        if (!dist[i]) continue
        let m = dist[i]
        if (j < cols - 1 && dist[i + 1] + 1 < m) m = dist[i + 1] + 1
        if (v < rows - 1 && dist[i + cols] + 1 < m) m = dist[i + cols] + 1
        if (v < rows - 1 && j < cols - 1 && dist[i + cols + 1] + 1.414 < m) m = dist[i + cols + 1] + 1.414
        if (v < rows - 1 && j > 0 && dist[i + cols - 1] + 1.414 < m) m = dist[i + cols - 1] + 1.414
        dist[i] = m
      }
    }
    const lambda = 2 * rLow
    for (let i = 0; i < N; i++) if (H[i]) fade[i] = Math.exp(-dist[i] / lambda)
  }
  // De gladde laag (toon per ring plus verloop), voor het gat EN voor de
  // bekende iris eromheen: S = L + verloop. Wat de foto daarvan afwijkt is
  // structuur (vezels, holtes, korrel).
  const S: Float32Array[] = []
  /** Het verloop zelf, zonder uitdoven: nodig om het van een voorbeeld mee te kunnen nemen. */
  const LOW: Float32Array[] = []
  for (let c = 0; c < 3; c++) {
    const d = new Float32Array(N)
    for (let i = 0; i < N; i++) if (K[i]) d[i] = P[c][i] - L[c][i]
    // Eerst het gladde verloop van de bekende iris zelf (zonder losse
    // holtes of vezels aan de rand van het gat), dan pas doortrekken: anders
    // smeert een donkere holte die toevallig aan de rand ligt het gat in.
    const lowC = new Float32Array(CN)
    for (let i = 0; i < N; i++) if (K[i]) lowC[blockOf[i]] += d[i]
    box2(lowC, rL)
    for (let b = 0; b < CN; b++) lowC[b] = KS[b] ? lowC[b] / kw[b] : 0
    pullPush(lowC, KS, cw, ch)
    blurAll(lowC, cw, ch, rSeam, normSeam)
    const sm = d
    const lw = new Float32Array(N)
    const l = L[c]
    for (let v = 0; v < rows; v++) {
      const fy = Math.max(0, Math.min(ch - 1, (v + 0.5) / f - 0.5))
      const y0 = Math.min(Math.max(0, ch - 2), Math.floor(fy))
      const ty = ch > 1 ? fy - y0 : 0
      const ra = y0 * cw
      const rb = Math.min(ch - 1, y0 + 1) * cw
      const o = v * cols
      for (let j = 0; j < cols; j++) {
        const xa = upX0[j]
        const xb = xa + 1 < cw ? xa + 1 : xa
        const tx = upTx[j]
        const a = lowC[ra + xa] + (lowC[ra + xb] - lowC[ra + xa]) * tx
        const b = lowC[rb + xa] + (lowC[rb + xb] - lowC[rb + xa]) * tx
        lw[o + j] = healDebug.layers & 1 ? a + (b - a) * ty : 0
        const val = l[o + j] + lw[o + j] * fade[o + j]
        sm[o + j] = val < LOG_MIN ? LOG_MIN : val > LOG_MAX ? LOG_MAX : val
      }
    }
    S.push(sm)
    LOW.push(lw)
  }

  // Hoe sterk de structuur ter plaatse is (in het gat: vloeiend doorgetrokken
  // vanaf de rand). Een voorbeeld uit een contrastrijker of juist vlakker
  // stuk iris wordt daarmee op de sterkte van de omgeving van het gat gebracht.
  const energy = new Float32Array(CN)
  for (let i = 0; i < N; i++) {
    if (!K[i]) continue
    const a = P[0][i] - S[0][i]
    const b = P[1][i] - S[1][i]
    const c = P[2][i] - S[2][i]
    energy[blockOf[i]] += (a * a + b * b + c * c) / 3
  }
  box2(energy, rL)
  for (let b = 0; b < CN; b++) energy[b] = KS[b] ? energy[b] / kw[b] : 0
  pullPush(energy, KS, cw, ch)
  blurAll(energy, cw, ch, rSeam, normSeam)
  const sampleEnergy = (jf: number, vf: number): number => {
    const fx = Math.max(0, Math.min(cw - 1, (jf + 0.5) / f - 0.5))
    const fy = Math.max(0, Math.min(ch - 1, (vf + 0.5) / f - 0.5))
    const x0 = Math.min(Math.max(0, cw - 2), Math.floor(fx))
    const y0 = Math.min(Math.max(0, ch - 2), Math.floor(fy))
    const x1 = Math.min(cw - 1, x0 + 1)
    const y1 = Math.min(ch - 1, y0 + 1)
    const tx = fx - x0
    const ty = fy - y0
    const a = energy[y0 * cw + x0] + (energy[y0 * cw + x1] - energy[y0 * cw + x0]) * tx
    const b = energy[y1 * cw + x0] + (energy[y1 * cw + x1] - energy[y1 * cw + x0]) * tx
    return Math.max(0, a + (b - a) * ty)
  }

  // --- 5. Structuur: echte iris van dezelfde ring ----------------------------
  // De structuur in het gat is een stuk echte iris van dezelfde afstand tot de
  // pupil, om het pupilmidden gedraaid: gespiegeld vanaf links van het gat en
  // vanaf rechts, met een smalle overgang in het midden. De vezels lopen
  // daardoor in hun volle lengte langs de straal door, op ware grootte en met
  // hun eigen contrast en korrel. De pixels komen rechtstreeks uit de foto
  // (niet uit het poolbeeld), zodat er niets vervaagt.
  const ER = 2
  const gapC = ER + 2
  const c0 = period > 0 ? mTheta : 0
  const cN = period > 0 ? period : cols
  const wrap = (j: number): number => (period > 0 ? c0 + ((((j - c0) % period) + period) % period) : j)
  /** Bruikbaar als voorbeeld: bekend, met een randje bekende iris eromheen. */
  const Ks = new Uint8Array(N)
  {
    const ks = new Float32Array(N)
    for (let i = 0; i < N; i++) ks[i] = Kt[i]
    boxRows(ks, cols, rows, ER)
    boxCols(ks, cols, rows, ER)
    const fullK = (2 * ER + 1) * (2 * ER + 1) - 0.5
    for (let v = ER; v < rows - ER; v++) for (let j = ER; j < cols - ER; j++) if (ks[v * cols + j] > fullK) Ks[v * cols + j] = 1
  }
  // Van waar tot waar (in kolommen) loopt het gat? Bij een heel rondlopend
  // poolbeeld: tegenover de grootste lege boog.
  let first = -1
  let last = -1
  {
    const colHas = new Uint8Array(cN)
    for (let v = 0; v < rows; v++) {
      const o = v * cols + c0
      for (let j = 0; j < cN; j++) if (H[o + j]) colHas[j] = 1
    }
    if (period > 0) {
      let run = 0
      let best = 0
      let bestEnd = -1
      for (let j = 0; j < 2 * cN; j++) {
        if (colHas[j % cN]) {
          run = 0
        } else if (++run > best && run <= cN) {
          best = run
          bestEnd = j % cN
        }
      }
      if (best >= 2 * gapC + 8 && best < cN) {
        first = (bestEnd + 1) % cN
        last = first + (cN - best) - 1
      }
    } else {
      for (let j = 0; j < cN; j++) {
        if (!colHas[j]) continue
        if (first < 0) first = j
        last = j
      }
    }
  }
  const haveSrc = first >= 0
  const AL = c0 + first - gapC
  const AR = c0 + last + gapC
  const wStep = Math.max(2 * ER + 4, Math.round(0.1 / dTheta))
  const kL = new Int8Array(N).fill(-1)
  const kR = new Int8Array(N).fill(-1)
  const wL = new Float32Array(N)
  const wR = new Float32Array(N)
  if (haveSrc && healDebug.layers & 2) {
    const kMax = Math.min(100, Math.floor((period > 0 ? period : cols) / wStep))
    const pL = new Float32Array(N)
    const hN = new Float32Array(N)
    /** Het dichtstbijzijnde bruikbare voorbeeld links (of rechts) voor kolom q, vanaf stap k0; -1 = geen. */
    const firstL = (o: number, q: number, k0: number): number => {
      for (let k = k0; k <= kMax; k++) {
        const jl = 2 * AL - q - k * wStep
        if (period === 0 && jl < 0) break
        if (Ks[o + wrap(jl)]) return k
      }
      return -1
    }
    const firstR = (o: number, q: number, k0: number): number => {
      for (let k = k0; k <= kMax; k++) {
        const jr = 2 * AR - q + k * wStep
        if (period === 0 && jr >= cols) break
        if (Ks[o + wrap(jr)]) return k
      }
      return -1
    }
    for (let v = 0; v < rows; v++) {
      const o = v * cols
      const tPx = Math.max(24, s0 + v)
      let ju = c0 + first
      const end = c0 + last
      while (ju <= end) {
        if (!H[o + wrap(ju)]) {
          ju++
          continue
        }
        const a = ju
        while (ju <= end && H[o + wrap(ju)]) ju++
        const b = ju - 1
        const len = b - a + 1
        const mid = (a + b) / 2
        const T = Math.max(2, Math.min(len / 2, SEAM_PX / (tPx * dTheta)))
        for (let q = a; q <= b; q++) {
          const i = o + wrap(q)
          let t = (q - mid) / T + 0.5
          t = t < 0 ? 0 : t > 1 ? 1 : t
          pL[i] = 1 - t * t * (3 - 2 * t)
          hN[i] = 1
          kL[i] = firstL(o, q, 0)
          kR[i] = firstR(o, q, 0)
        }
      }
    }
    // Is het dichtstbijzijnde stuk iris zelf onbruikbaar (een ander gat,
    // ooglid, schaduw), dan komt het voorbeeld van verder weg. Dat wordt per
    // tegel van het gat beslist, zodat de structuur in grote stukken aaneen
    // blijft in plaats van in snippers.
    // Heeft een punt aan de ene kant een voorbeeld vlakbij en aan de andere
    // kant alleen ver weg, dan telt alleen dat van vlakbij: een heel stuk echte
    // iris is beter dan een lappendeken.
    const lone = new Uint8Array(N)
    for (let i = 0; i < N; i++) {
      if (!H[i]) continue
      if (kL[i] === 0 && kR[i] !== 0) {
        kR[i] = -1
        lone[i] = 1
      } else if (kR[i] === 0 && kL[i] !== 0) {
        kL[i] = -1
        lone[i] = 1
      }
    }
    const span = last - first + 1
    const stray = new Uint8Array(N)
    const tw = Math.ceil(span / K_TILE)
    const th = Math.ceil(rows / K_TILE)
    for (let side = 0; side < 2; side++) {
      const kk = side === 0 ? kL : kR
      const firstK = side === 0 ? firstL : firstR
      const tileK = new Int8Array(tw * th).fill(-1)
      const idx: number[] = []
      const qs: number[] = []
      for (let ty = 0; ty < th; ty++) {
        for (let tx = 0; tx < tw; tx++) {
          idx.length = 0
          qs.length = 0
          let needs = false
          for (let v = ty * K_TILE; v < Math.min(rows, (ty + 1) * K_TILE); v++) {
            for (let q = c0 + first + tx * K_TILE; q < Math.min(c0 + last + 1, c0 + first + (tx + 1) * K_TILE); q++) {
              const i = v * cols + wrap(q)
              if (!H[i] || lone[i]) continue
              idx.push(i)
              qs.push(q)
              if (kk[i] !== 0) needs = true
            }
          }
          if (!idx.length) continue
          if (!needs) {
            tileK[ty * tw + tx] = 0
            continue
          }
          let bestK = -1
          let bestN = 0
          // Eerst de keuze van de tegels ernaast (dan loopt de structuur door), daarna van dichtbij naar ver.
          const near1 = tx > 0 ? tileK[ty * tw + tx - 1] : -1
          const near2 = ty > 0 ? tileK[(ty - 1) * tw + tx] : -1
          for (let a = -2; a <= kMax; a++) {
            const k = a === -2 ? near1 : a === -1 ? near2 : a
            if (k < 0) continue
            let ok = 0
            for (let e = 0; e < idx.length; e++) {
              const o = idx[e] - (idx[e] % cols)
              const j = side === 0 ? 2 * AL - qs[e] - k * wStep : 2 * AR - qs[e] + k * wStep
              if (period === 0 && (j < 0 || j >= cols)) continue
              if (Ks[o + wrap(j)]) ok++
            }
            if (ok > bestN) {
              bestN = ok
              bestK = k
            }
            // De keuze van een buurtegel volgen mag al bij minder.
            if (ok >= (a < 0 ? 0.6 : 0.85) * idx.length) {
              bestK = k
              break
            }
          }
          if (bestK < 0) continue
          tileK[ty * tw + tx] = bestK
          for (let e = 0; e < idx.length; e++) {
            const i = idx[e]
            const o = i - (i % cols)
            const j = side === 0 ? 2 * AL - qs[e] - bestK * wStep : 2 * AR - qs[e] + bestK * wStep
            if (!(period === 0 && (j < 0 || j >= cols)) && Ks[o + wrap(j)]) {
              kk[i] = bestK
            } else {
              // Een los punt dat de keuze van zijn tegel niet kan volgen: liever
              // het voorbeeld van de andere kant dan een snipper van elders.
              const k = firstK(o, qs[e], bestK)
              kk[i] = k >= 0 ? k : kk[i]
              if (kk[i] >= 0) stray[i] |= side + 1
            }
          }
        }
      }
    }
    for (let i = 0; i < N; i++) {
      if (!stray[i]) continue
      if (stray[i] & 1 && kR[i] >= 0 && !(stray[i] & 2)) kL[i] = -1
      else if (stray[i] & 2 && kL[i] >= 0 && !(stray[i] & 1)) kR[i] = -1
    }
    // De naad niet per ring laten verspringen.
    boxCols(pL, cols, rows, 3)
    boxCols(hN, cols, rows, 3)
    for (let i = 0; i < N; i++) {
      if (!H[i] || hN[i] <= 0) continue
      const p = pL[i] / hN[i]
      const l = kL[i] >= 0
      const r = kR[i] >= 0
      wL[i] = l ? (r ? p : 1) : 0
      wR[i] = r ? (l ? 1 - p : 1) : 0
    }
    // Waar een van de twee voorbeelden ophoudt bruikbaar te zijn: zacht overgaan.
    boxRows(wL, cols, rows, 2)
    boxCols(wL, cols, rows, 2)
    boxRows(wR, cols, rows, 2)
    boxCols(wR, cols, rows, 2)
    for (let i = 0; i < N; i++) {
      const l = kL[i] >= 0 ? wL[i] : 0
      const r = kR[i] >= 0 ? wR[i] : 0
      const sum = l + r
      wL[i] = sum > 0 ? l / sum : 0
      wR[i] = sum > 0 ? r / sum : 0
    }
  }

  // --- 6. Terug naar de foto -------------------------------------------------
  const F = [new Float32Array(bw * bh), new Float32Array(bw * bh), new Float32Array(bw * bh)]
  const A = new Float32Array(bw * bh)
  const S0 = S[0]
  const S1 = S[1]
  const S2 = S[2]
  const smooth = new Float64Array(3)
  const texel = new Float64Array(3)
  const detail = new Float64Array(3)
  const lowSrc = new Float64Array(3)
  /** De gladde laag op een plek in het poolbeeld. */
  const sampleSmooth = (jf: number, vf: number, out: Float64Array, A0 = S0, A1 = S1, A2 = S2) => {
    if (jf < 0) jf = 0
    if (jf > cols - 1.001) jf = cols - 1.001
    const j0 = Math.floor(jf)
    const v0 = Math.floor(vf)
    const tx = jf - j0
    const ty = vf - v0
    const i = v0 * cols + j0
    const w00 = (1 - tx) * (1 - ty)
    const w01 = tx * (1 - ty)
    const w10 = (1 - tx) * ty
    const w11 = tx * ty
    out[0] = A0[i] * w00 + A0[i + 1] * w01 + A0[i + cols] * w10 + A0[i + cols + 1] * w11
    out[1] = A1[i] * w00 + A1[i + 1] * w01 + A1[i + cols] * w10 + A1[i + cols + 1] * w11
    out[2] = A2[i] * w00 + A2[i + 1] * w01 + A2[i + cols] * w10 + A2[i + cols + 1] * w11
  }
  /** De foto op een plek (bicubisch), als logaritme. Geeft false buiten de foto. */
  const samplePhoto = (x: number, y: number, out: Float64Array): boolean => {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    if (x0 < 1 || y0 < 1 || x0 + 2 >= sw || y0 + 2 >= sh) return false
    cubicWeights(x - x0, wx)
    cubicWeights(y - y0, wy)
    let r = 0
    let g = 0
    let b = 0
    for (let m = 0; m < 4; m++) {
      let q = ((y0 + m - 1) * sw + x0 - 1) * 4
      const wm = wy[m]
      for (let n = 0; n < 4; n++, q += 4) {
        const w = wx[n] * wm
        r += sd[q] * w
        g += sd[q + 1] * w
        b += sd[q + 2] * w
      }
    }
    out[0] = Math.log((r < 0 ? 0 : r > 65535 ? 65535 : r) / 65535 + LOG_EPS)
    out[1] = Math.log((g < 0 ? 0 : g > 65535 ? 65535 : g) / 65535 + LOG_EPS)
    out[2] = Math.log((b < 0 ? 0 : b > 65535 ? 65535 : b) / 65535 + LOG_EPS)
    return true
  }
  /** Structuur (foto min gladde laag) op kolom jf (mag buiten het poolbeeld vallen als het rondloopt), ring vf. */
  const sampleDetail = (jf: number, vf: number, s: number, weight: number, want: number, keep: number): boolean => {
    const th = thetaStart + jf * dTheta
    const ux = Math.cos(th)
    const uy = Math.sin(th)
    const rp = radii.pupil(ux, uy)
    const t = s <= Rp ? (s * rp) / Rp : rp + ((s - Rp) * radii.gap(ux, uy, rp)) / Ri
    if (!samplePhoto(pcx + t * ux, pcy + t * uy, texel)) return false
    let jw = jf
    if (period > 0) {
      jw = c0 + ((jf - c0) % period)
      if (jw < c0) jw += period
    }
    sampleSmooth(jw, vf, smooth)
    if (keep > 0.01) {
      // Diep in een groot gat is er geen verloop van de omgeving meer om op
      // aan te sluiten: daar komt ook het verloop van het voorbeeld mee (de
      // golving van de kraag, lichte en donkere velden). Anders blijven alleen
      // strakke ringen over.
      sampleSmooth(jw, vf, lowSrc, LOW[0], LOW[1], LOW[2])
      smooth[0] -= keep * lowSrc[0]
      smooth[1] -= keep * lowSrc[1]
      smooth[2] -= keep * lowSrc[2]
    }
    // Op de sterkte van de omgeving van het gat brengen (binnen grenzen: ruis niet opblazen).
    const gain = Math.sqrt(want / Math.max(1e-7, sampleEnergy(jw, vf)))
    weight *= gain < GAIN_MIN ? GAIN_MIN : gain > GAIN_MAX ? GAIN_MAX : gain
    detail[0] += weight * (texel[0] - smooth[0])
    detail[1] += weight * (texel[1] - smooth[1])
    detail[2] += weight * (texel[2] - smooth[2])
    return true
  }
  const target = new Float64Array(3)
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const li = (y + comp.y0) * uw + (x + comp.x0)
      if (labels[li] !== comp.id) continue
      const o = y * bw + x
      A[o] = soft[li]
      const dx = x + bx0 - pcx
      const dy = y + by0 - pcy
      const th = Math.atan2(dy, dx)
      let jf = period > 0 ? (th + Math.PI) / dTheta + mTheta : (wrapPi(th - thetaC) - dMin) / dTheta + mTheta
      const s = sOf(dx, dy)
      let vf = s - s0
      if (jf < 0) jf = 0
      if (jf > cols - 1.001) jf = cols - 1.001
      if (vf < 0) vf = 0
      if (vf > rows - 1.001) vf = rows - 1.001
      sampleSmooth(jf, vf, target)
      const i = Math.round(vf) * cols + Math.round(jf)
      const l = wL[i]
      const r = wR[i]
      if (l + r > 0) {
        // De kolom doorgeteld vanaf het begin van het gat (voorbij het einde van de ronde).
        const ju = period > 0 && jf - c0 < first - 0.5 ? jf + period : jf
        detail[0] = detail[1] = detail[2] = 0
        let norm = 0
        const want = sampleEnergy(jf, vf)
        const keep = 1 - fade[i]
        if (l > 0 && sampleDetail(2 * AL - ju - kL[i] * wStep, vf, s, l, want, keep)) norm += l * l
        if (r > 0 && sampleDetail(2 * AR - ju + kR[i] * wStep, vf, s, r, want, keep)) norm += r * r
        if (norm > 0) {
          // Twee structuren door elkaar zijn samen vlakker dan elk apart: terug op sterkte.
          const k = 1 / Math.sqrt(norm)
          target[0] += detail[0] * k
          target[1] += detail[1] * k
          target[2] += detail[2] * k
        }
      }
      for (let c = 0; c < 3; c++) {
        const val = Math.exp(target[c] < LOG_MIN ? LOG_MIN : target[c] > LOG_MAX ? LOG_MAX : target[c]) - LOG_EPS
        F[c][o] = val < 0 ? 0 : val > 1 ? 1 : val
      }
    }
  }

  if (healDebug.layers & 4) addGrain(ctx, comp, F, A, bw, bh)

  const data = new Uint16Array(bw * bh * 4)
  for (let o = 0; o < bw * bh; o++) {
    const a = A[o]
    if (a <= 0) continue
    for (let c = 0; c < 3; c++) {
      const val = F[c][o]
      data[o * 4 + c] = val <= 0 ? 0 : val >= 1 ? 65535 : Math.round(val * 65535)
    }
    data[o * 4 + 3] = Math.round(a * 65535)
  }
  return { x: bx0, y: by0, raster: { width: bw, height: bh, data } }
}

// ---------------------------------------------------------------------------
// Korrel: het heen en weer rekenen maakt de fijnste ruis zachter. Meet hoeveel
// korrel de omgeving heeft (per helderheid) en vul het tekort aan, zodat de
// herstelde plek niet gladder is dan de rest. De meting (Immerkaer) reageert
// op korrel en nauwelijks op lijnen en randen, zodat een foto zonder ruis ook
// geen ruis krijgt.
// ---------------------------------------------------------------------------

const GRAIN_BINS = 16

function cubicWeights(t: number, out: Float64Array) {
  const t2 = t * t
  const t3 = t2 * t
  out[0] = -0.5 * t3 + t2 - 0.5 * t
  out[1] = 1.5 * t3 - 2.5 * t2 + 1
  out[2] = -1.5 * t3 + 2 * t2 + 0.5 * t
  out[3] = 0.5 * t3 - 0.5 * t2
}

function addGrain(ctx: Ctx, comp: Component, F: Float32Array[], A: Float32Array, bw: number, bh: number) {
  const { src, ux, uy, uw, uh, U, excluded } = ctx
  const sw = src.width
  const sh = src.height
  const sd = src.data
  const bx0 = comp.x0 + ux
  const by0 = comp.y0 + uy

  // Omgeving: een rand om de plek heen, alleen onaangetaste pixels.
  const ring = Math.max(12, Math.round(Math.max(bw, bh) * 0.25))
  const gx0 = Math.max(1, bx0 - ring)
  const gy0 = Math.max(1, by0 - ring)
  const gx1 = Math.min(sw - 2, bx0 + bw - 1 + ring)
  const gy1 = Math.min(sh - 2, by0 + bh - 1 + ring)
  const sum = new Float64Array(GRAIN_BINS * 3)
  const cnt = new Float64Array(GRAIN_BINS)
  const isU = (x: number, y: number): boolean => {
    const lx = x - ux
    const ly = y - uy
    return lx >= 0 && ly >= 0 && lx < uw && ly < uh && U[ly * uw + lx] === 1
  }
  // Voor de maat van de korrel is een steekproef van zo'n 150.000 punten ruim genoeg.
  const step = Math.max(1, Math.ceil(Math.sqrt(((gx1 - gx0) * (gy1 - gy0)) / 150_000)))
  const row = sw * 4
  for (let y = gy0; y <= gy1; y += step) {
    for (let x = gx0; x <= gx1; x += step) {
      // Sla alles over wat het herstelgebied raakt.
      if (x + 1 >= ux && x - 1 < ux + uw && y + 1 >= uy && y - 1 < uy + uh) {
        let touched = false
        for (let dy = -1; dy <= 1 && !touched; dy++) for (let dx = -1; dx <= 1; dx++) if (isU(x + dx, y + dy)) touched = true
        if (touched) continue
      }
      if (excluded && excluded(x, y)) continue
      const o = (y * sw + x) * 4
      const lum = (sd[o] + sd[o + 1] + sd[o + 2]) / (3 * 65535)
      const bin = Math.min(GRAIN_BINS - 1, Math.floor(lum * GRAIN_BINS))
      cnt[bin]++
      for (let c = 0; c < 3; c++) {
        const q = o + c
        const lap = 4 * sd[q] - 2 * (sd[q - 4] + sd[q + 4] + sd[q - row] + sd[q + row]) + sd[q - row - 4] + sd[q - row + 4] + sd[q + row - 4] + sd[q + row + 4]
        sum[bin * 3 + c] += Math.abs(lap) / 65535
      }
    }
  }
  // Tabel: korrel per helderheid; lege vakken lenen van de buren.
  const table = new Float64Array(GRAIN_BINS * 3)
  const valid: number[] = []
  for (let b = 0; b < GRAIN_BINS; b++) if (cnt[b] >= 40) valid.push(b)
  if (!valid.length) return
  for (let b = 0; b < GRAIN_BINS; b++) {
    let best = valid[0]
    for (const q of valid) if (Math.abs(q - b) < Math.abs(best - b)) best = q
    for (let c = 0; c < 3; c++) table[b * 3 + c] = sum[best * 3 + c] / cnt[best]
  }

  // Hoeveel korrel heeft de opvulling nu, en hoeveel hoort er te zijn?
  const have = [0, 0, 0]
  const want = [0, 0, 0]
  // Ook hier volstaat een steekproef.
  const hstep = Math.max(1, Math.ceil(Math.sqrt((bw * bh) / 100_000)))
  for (let y = 1; y < bh - 1; y += hstep) {
    for (let x = 1; x < bw - 1; x += hstep) {
      const o = y * bw + x
      if (A[o] < 0.999) continue
      let inside = true
      for (let dy = -1; dy <= 1 && inside; dy++) for (let dx = -1; dx <= 1; dx++) if (A[o + dy * bw + dx] <= 0) inside = false
      if (!inside) continue
      const lum = (F[0][o] + F[1][o] + F[2][o]) / 3
      const bin = Math.min(GRAIN_BINS - 1, Math.max(0, Math.floor(lum * GRAIN_BINS)))
      for (let c = 0; c < 3; c++) {
        const f = F[c]
        const lap = 4 * f[o] - 2 * (f[o - 1] + f[o + 1] + f[o - bw] + f[o + bw]) + f[o - bw - 1] + f[o - bw + 1] + f[o + bw - 1] + f[o + bw + 1]
        have[c] += Math.abs(lap)
        want[c] += table[bin * 3 + c]
      }
    }
  }
  const deficit = [0, 0, 0]
  let any = false
  for (let c = 0; c < 3; c++) {
    if (want[c] <= 0) continue
    const k = Math.min(1, have[c] / want[c])
    deficit[c] = 1 - k * k
    if (deficit[c] > 0.02) any = true
  }
  if (!any) return

  // Gemiddelde afwijking -> standaardafwijking: x wortel(pi/2), gedeeld door 6
  // (de versterking van het meetfilter voor witte ruis).
  const toSigma = 1.2533 / 6
  const rng = mulberry((bx0 * 73856093) ^ (by0 * 19349663) ^ (bw * 83492791))
  for (let o = 0; o < bw * bh; o++) {
    if (A[o] <= 0) continue
    const lum = (F[0][o] + F[1][o] + F[2][o]) / 3
    const bin = Math.min(GRAIN_BINS - 1, Math.max(0, Math.floor(lum * GRAIN_BINS)))
    for (let c = 0; c < 3; c++) {
      if (deficit[c] <= 0) continue
      const sigma = table[bin * 3 + c] * toSigma * Math.sqrt(deficit[c])
      // Som van drie gelijkmatige getallen: bijna een normale verdeling.
      const n = (rng() + rng() + rng() - 1.5) * 2
      F[c][o] += n * sigma
    }
  }
}
