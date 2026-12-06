// Reflecties van lamp, flitser, softbox of raam automatisch vinden.
//
// Een reflectie is licht dat BOVENOP het oog ligt. Ze wordt dus niet gezocht
// als "witte vlek", maar als een plek die duidelijk lichter is dan het
// irisweefsel op dezelfde afstand tot de pupil (of dan het zwart van de
// pupil), in alle kleuren tegelijk lichter of vreemd van kleur (blauw van de
// lucht, wit van een lamp), en massief genoeg om geen vezel te zijn. Lichte
// irissen, de lichte kraag rond de pupil en lichte vezels vallen daardoor af:
// die horen bij hun eigen ring.

import { ellipseDistance } from '../core/geometry'
import type { Ellipse, Raster } from '../core/types'
import { makeRadii, type EyeGeometry, type ExcludeMask, type RegionMask } from './inpaint'

export interface DetectedReflections {
  /** 255 = reflectie, iets ruimer genomen dan de zichtbare rand en gloed. */
  mask: RegionMask
  /** Aantal gevonden reflecties. */
  count: number
}

/** Alleen voor onderzoek: tussenresultaten op het zoekraster. */
export interface DetectDebug {
  gw: number
  gh: number
  s: number
  x0: number
  y0: number
  seed: Uint8Array
  out: Uint8Array
  log: string[]
}

/** Zoekraster: de iris is hierin ongeveer zo veel cellen breed. */
const GRID_TARGET = 700
/** Aantal ringen van pupilmidden tot irisrand voor de statistiek. */
const RINGS = 40

function percentile(hist: Uint32Array, total: number, p: number): number {
  let acc = 0
  const target = total * p
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i]
    if (acc >= target) return (i + 0.5) / hist.length
  }
  return 1
}

interface Grid {
  gw: number
  gh: number
  s: number
  x0: number
  y0: number
  /** Gemiddelde kleur per cel, 0..1. */
  r: Float32Array
  g: Float32Array
  b: Float32Array
  /** Ring per cel (0 = pupilmidden), of -1 buiten de iris of achter het ooglid. */
  ring: Int16Array
  /** Taartpunt per cel: de hoek rond het pupilmidden. */
  sector: Uint8Array
  /** Aantal ringen dat binnen de pupil valt. */
  pupilRings: number
  insideCount: number
}

function buildGrid(src: Raster, geom: EyeGeometry, exclude?: ExcludeMask): Grid | null {
  const iris = geom.iris
  const R = (iris.rx + iris.ry) / 2
  if (!(R > 4)) return null
  const rmax = Math.max(iris.rx, iris.ry) * 1.03
  const x0 = Math.max(0, Math.floor(iris.cx - rmax))
  const y0 = Math.max(0, Math.floor(iris.cy - rmax))
  const x1 = Math.min(src.width - 1, Math.ceil(iris.cx + rmax))
  const y1 = Math.min(src.height - 1, Math.ceil(iris.cy + rmax))
  if (x1 <= x0 || y1 <= y0) return null
  const s = Math.max(1, Math.floor((2 * R) / GRID_TARGET))
  const gw = Math.ceil((x1 - x0 + 1) / s)
  const gh = Math.ceil((y1 - y0 + 1) / s)
  const n = gw * gh
  const r = new Float32Array(n)
  const g = new Float32Array(n)
  const b = new Float32Array(n)
  const ring = new Int16Array(n).fill(-1)
  const sector = new Uint8Array(n)
  const radii = makeRadii(geom)
  const pcx = geom.pupil.cx
  const pcy = geom.pupil.cy
  // De pupil krijgt ringen naar verhouding van zijn grootte.
  const pupilMean = (Math.max(1, geom.pupil.rx) + Math.max(1, geom.pupil.ry)) / 2
  const pupilRings = Math.max(4, Math.min(RINGS - 8, Math.round((RINGS * pupilMean) / R)))
  let insideCount = 0
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let sr = 0
      let sg = 0
      let sb = 0
      let c = 0
      const py1 = Math.min(y1, y0 + gy * s + s - 1)
      const px1 = Math.min(x1, x0 + gx * s + s - 1)
      for (let py = y0 + gy * s; py <= py1; py++) {
        let i = (py * src.width + x0 + gx * s) * 4
        for (let px = x0 + gx * s; px <= px1; px++, i += 4) {
          sr += src.data[i]
          sg += src.data[i + 1]
          sb += src.data[i + 2]
          c++
        }
      }
      const k = 1 / (c * 65535)
      const i = gy * gw + gx
      r[i] = sr * k
      g[i] = sg * k
      b[i] = sb * k
      const cx = x0 + (gx + 0.5) * s
      const cy = y0 + (gy + 0.5) * s
      if (ellipseDistance(iris, cx, cy) > 1) continue
      if (exclude) {
        const ex = Math.floor((cx - exclude.x) / exclude.scale)
        const ey = Math.floor((cy - exclude.y) / exclude.scale)
        if (ex >= 0 && ey >= 0 && ex < exclude.width && ey < exclude.height && exclude.data[ey * exclude.width + ex] > 127) continue
      }
      const dx = cx - pcx
      const dy = cy - pcy
      const t = Math.hypot(dx, dy)
      let q: number
      if (t < 1e-6) {
        q = 0
      } else {
        const rp = radii.pupil(dx / t, dy / t)
        if (t <= rp) q = (t / rp) * pupilRings
        else q = pupilRings + ((t - rp) / radii.gap(dx / t, dy / t, rp)) * (RINGS - pupilRings)
      }
      ring[i] = Math.max(0, Math.min(RINGS - 1, Math.floor(q)))
      sector[i] = Math.min(SECTORS - 1, Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * SECTORS))
      insideCount++
    }
  }
  return { gw, gh, s, x0, y0, r, g, b, ring, sector, pupilRings, insideCount }
}

/** Blokgemiddelde (2r+1) over het raster. */
function boxBlur(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(a.length)
  const out = new Float32Array(a.length)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let sum = 0
    let cnt = 0
    for (let x = 0; x < Math.min(r, w); x++) {
      sum += a[o + x]
      cnt++
    }
    for (let x = 0; x < w; x++) {
      if (x + r < w) {
        sum += a[o + x + r]
        cnt++
      }
      if (x - r - 1 >= 0) {
        sum -= a[o + x - r - 1]
        cnt--
      }
      tmp[o + x] = sum / cnt
    }
  }
  const acc = new Float32Array(w)
  let cnt = 0
  for (let y = 0; y < Math.min(r, h); y++) {
    for (let x = 0; x < w; x++) acc[x] += tmp[y * w + x]
    cnt++
  }
  for (let y = 0; y < h; y++) {
    if (y + r < h) {
      for (let x = 0; x < w; x++) acc[x] += tmp[(y + r) * w + x]
      cnt++
    }
    if (y - r - 1 >= 0) {
      for (let x = 0; x < w; x++) acc[x] -= tmp[(y - r - 1) * w + x]
      cnt--
    }
    for (let x = 0; x < w; x++) out[y * w + x] = acc[x] / cnt
  }
  return out
}

interface Analysis extends Grid {
  /** Hoeveel lichter dan het weefsel op deze ring, in deze hoek van de iris (gemiddeld over de kleuren). */
  excess: Float32Array
  /** De kleur die het minst is toegenomen: negatief = een kleur is juist donkerder (pigment, geen licht). */
  add: Float32Array
  /** Vanaf deze toename is een cel zeker reflectie. */
  tHi: Float32Array
  /** Vanaf deze toename is een cel reflectie als ook de kleur vreemd is. */
  tMid: Float32Array
  /** 1 = kleur die op deze plek niet thuishoort. */
  foreign: Uint8Array
  /** Hoe ver de kleursoort van die van het weefsel af ligt. */
  cdist: Float32Array
  /** Spreiding van de helderheid van het weefsel ter plaatse. */
  sigma: Float32Array
  /** 1 = steekt ver boven de hele ring uit. */
  blatant: Uint8Array
  /** 1 = ligt onder iets dat van buiten over de iris heen komt (ooglid, oogwit). */
  covered: Uint8Array
}

/** Aantal taartpunten rond de pupil, en hoeveel buren aan elke kant meetellen. */
const SECTORS = 24
const SECTOR_WINDOW = 3
/** Kanalen van de statistiek: rood, groen, blauw, helderheid, aandeel rood, aandeel blauw. */
const NSTAT = 6

function analyse(grid: Grid): Analysis {
  const { gw, gh, r, g, b, ring, sector } = grid
  const n = gw * gh
  const NB = RINGS * SECTORS
  // Kleursoort los van de helderheid: aandeel rood en aandeel blauw.
  const cr = new Float32Array(n)
  const cb = new Float32Array(n)
  const hist: Uint32Array[] = []
  for (let c = 0; c < NSTAT; c++) hist.push(new Uint32Array(NB * 256))
  for (let i = 0; i < n; i++) {
    const q = ring[i]
    if (q < 0) continue
    const o = (q * SECTORS + sector[i]) * 256
    const sum = r[i] + g[i] + b[i] + 0.06
    cr[i] = r[i] / sum
    cb[i] = b[i] / sum
    hist[0][o + Math.min(255, Math.floor(r[i] * 256))]++
    hist[1][o + Math.min(255, Math.floor(g[i] * 256))]++
    hist[2][o + Math.min(255, Math.floor(b[i] * 256))]++
    hist[3][o + Math.min(255, Math.floor(((r[i] + g[i] + b[i]) / 3) * 256))]++
  }

  // Voorronde over hele ringen: wat daar ver bovenuit steekt is zeker geen
  // weefsel. Die cellen tellen hieronder niet mee, zodat een grote reflectie
  // de plaatselijke maat niet naar zich toe trekt.
  const blatant = new Uint8Array(n)
  /** 1 = hoort bij een gebied dat van buiten over de iris heen ligt (ooglid, oogwit). */
  const covered = new Uint8Array(n)
  {
    const ringMed = [0, 1, 2].map(() => new Float32Array(RINGS).fill(-1))
    const ringSpread = new Float32Array(RINGS)
    const ringCSpread = new Float32Array(RINGS)
    const a = [0, 1, 2].map(() => new Uint32Array(256))
    // Kleursoort per hele ring (alle cellen).
    const ch = [new Uint32Array(RINGS * 256), new Uint32Array(RINGS * 256)]
    for (let i = 0; i < n; i++) {
      const q = ring[i]
      if (q < 0) continue
      ch[0][q * 256 + Math.min(255, Math.floor(cr[i] * 256))]++
      ch[1][q * 256 + Math.min(255, Math.floor(cb[i] * 256))]++
    }
    for (let q = 0; q < RINGS; q++) {
      a[0].fill(0)
      let total = 0
      for (let sec = 0; sec < SECTORS; sec++) {
        const o = (q * SECTORS + sec) * 256
        for (let k = 0; k < 256; k++) a[0][k] += hist[3][o + k]
      }
      for (let k = 0; k < 256; k++) total += a[0][k]
      if (total < 12) continue
      ringMed[0][q] = percentile(a[0], total, 0.5)
      const up = percentile(a[0], total, 0.84) - ringMed[0][q]
      const down = ringMed[0][q] - percentile(a[0], total, 0.16)
      ringSpread[q] = Math.max(0.012, Math.min(up, 2 * down + 0.02))
      let cs = 0
      for (let c = 0; c < 2; c++) {
        const h = ch[c].subarray(q * 256, q * 256 + 256)
        ringMed[c + 1][q] = percentile(h, total, 0.5)
        cs = Math.max(cs, (percentile(h, total, 0.84) - percentile(h, total, 0.16)) / 2)
      }
      ringCSpread[q] = Math.max(0.012, cs)
    }
    // De pupil als geheel: een reflectie midden op de pupil vult hele ringen,
    // maar is nog steeds lichter dan het zwart van de rest van de pupil.
    const pupilCore = grid.pupilRings - 2
    let pupilDark = -1
    let pupilSpread = 0
    {
      a[0].fill(0)
      let total = 0
      for (let q = 0; q < pupilCore; q++) {
        for (let sec = 0; sec < SECTORS; sec++) {
          const o = (q * SECTORS + sec) * 256
          for (let k = 0; k < 256; k++) a[0][k] += hist[3][o + k]
        }
      }
      for (let k = 0; k < 256; k++) total += a[0][k]
      if (total >= 50) {
        const p30 = percentile(a[0], total, 0.3)
        pupilDark = p30
        pupilSpread = Math.max(0.012, 1.32 * (p30 - percentile(a[0], total, 0.1)))
      }
    }
    const NB = RINGS * SECTORS
    const tissueRing = grid.pupilRings + Math.round(0.7 * (RINGS - grid.pupilRings))
    const binAll = new Uint32Array(NB)
    const binOdd = new Uint32Array(NB)
    for (let i = 0; i < n; i++) {
      const q = ring[i]
      if (q < 0) continue
      const w = Math.abs(q - grid.pupilRings) <= 2 ? 2 : 1
      let best = q
      for (let k = Math.max(0, q - w); k <= Math.min(RINGS - 1, q + w); k++) if (ringMed[0][k] > ringMed[0][best]) best = k
      if (ringMed[0][best] < 0) continue
      const y = (r[i] + g[i] + b[i]) / 3
      const bin = q * SECTORS + sector[i]
      binAll[bin]++
      const bright =
        y - ringMed[0][best] >= Math.max(4 * ringSpread[best], 0.07 + 0.35 * ringMed[0][best]) ||
        (q < pupilCore && pupilDark >= 0 && y - pupilDark >= Math.max(4 * pupilSpread, 0.07 + 0.35 * pupilDark))
      // "Vreemd": lichter dan het weefsel, of lichter en anders van kleur. Voor
      // de buitenste ringen (die zelf vol ooglid kunnen zitten) geldt het
      // weefsel van iets verder naar binnen als maat.
      const t = Math.min(q, tissueRing)
      const odd = y > ringMed[0][t] + ringSpread[t] && Math.hypot(cr[i] - ringMed[1][t], cb[i] - ringMed[2][t]) > Math.max(0.08, 3 * ringCSpread[t])
      const lighter = y - ringMed[0][t] >= Math.max(2.5 * ringSpread[t], 0.05 + 0.25 * ringMed[0][t])
      if (bright || odd || lighter) binOdd[bin]++
      if (!bright) continue
      blatant[i] = 1
      const o = bin * 256
      hist[0][o + Math.min(255, Math.floor(r[i] * 256))]--
      hist[1][o + Math.min(255, Math.floor(g[i] * 256))]--
      hist[2][o + Math.min(255, Math.floor(b[i] * 256))]--
      hist[3][o + Math.min(255, Math.floor(y * 256))]--
    }
    // Een ooglid (of oogwit) ligt van buitenaf over de iris: in een brede
    // strook taartpunten is de buitenste ring grotendeels "vreemd", en dat
    // loopt ring voor ring naar binnen door. Een reflectie is een eiland.
    const depth = new Int32Array(SECTORS).fill(RINGS)
    for (let sec = 0; sec < SECTORS; sec++) {
      let q = RINGS - 1
      while (q >= 0 && (binAll[q * SECTORS + sec] < 4 || binOdd[q * SECTORS + sec] >= 0.5 * binAll[q * SECTORS + sec])) q--
      depth[sec] = q + 1
    }
    // Alleen waar het minstens vier taartpunten (60 graden) breed is.
    const wide = new Uint8Array(NB)
    for (let q = 0; q < RINGS; q++) {
      for (let sec = 0; sec < SECTORS; sec++) {
        let run = 0
        while (run < SECTORS && depth[(sec + run) % SECTORS] <= q) run++
        if (run >= 4) for (let k = 0; k < run; k++) wide[q * SECTORS + ((sec + k) % SECTORS)] = 1
      }
    }
    for (let i = 0; i < n; i++) {
      const q = ring[i]
      if (q >= 0 && wide[q * SECTORS + sector[i]]) covered[i] = 1
    }
  }

  // Per ring en per taartpunt: wat is hier "gewoon weefsel"? Gemeten over de
  // taartpunten ernaast op dezelfde ring. Een reflectie maakt alleen lichter;
  // daarom geldt een waarde iets onder het midden als maat, en telt de
  // spreiding naar beneden zwaarder dan die naar boven. Zo blijft de maat goed
  // als een groot deel van het venster zelf reflectie is.
  const med: Float32Array[] = []
  for (let c = 0; c < NSTAT; c++) med.push(new Float32Array(NB))
  const spread = new Float32Array(NB)
  const cSpread = new Float32Array(NB)
  const have = new Uint8Array(NB)
  const acc: Uint32Array[] = []
  for (let c = 0; c < NSTAT; c++) acc.push(new Uint32Array(256))
  /** Tel de histogrammen van kanaal c0..c1 op over het venster rond (q, sec); geeft het aantal cellen. */
  const gather = (q: number, sec: number, c0: number, c1: number): number => {
    let total = 0
    for (let pass = 0; pass < 2 && total < 150; pass++) {
      // Te weinig cellen (kleine foto, midden van de pupil): dan de hele ring.
      const win = pass === 0 ? SECTOR_WINDOW : SECTORS >> 1
      total = 0
      for (let c = c0; c <= c1; c++) acc[c].fill(0)
      for (let d = -win; d <= win && d < SECTORS - win; d++) {
        const o = (q * SECTORS + ((sec + d + SECTORS) % SECTORS)) * 256
        for (let c = c0; c <= c1; c++) {
          const h = hist[c]
          const t = acc[c]
          for (let k = 0; k < 256; k++) t[k] += h[o + k]
        }
      }
      for (let k = 0; k < 256; k++) total += acc[c0][k]
    }
    return total
  }
  for (let q = 0; q < RINGS; q++) {
    for (let sec = 0; sec < SECTORS; sec++) {
      const total = gather(q, sec, 0, 3)
      if (total < 12) continue
      const o = q * SECTORS + sec
      have[o] = 1
      // Spreiding uit de donkere helft (daar zit geen reflectie in), tenzij de
      // lichte helft rustiger is.
      const p30 = percentile(acc[3], total, 0.3)
      const down = 1.32 * (p30 - percentile(acc[3], total, 0.1))
      const up = (percentile(acc[3], total, 0.84) - percentile(acc[3], total, 0.4)) / 1.25
      spread[o] = Math.max(0.012, Math.min(up, down + 0.02))
      // Het gewone weefsel: iets onder het midden, en nooit ver boven de donkere helft.
      const level = Math.min(0.4, 0.3 + (0.03 * spread[o]) / Math.max(1e-6, percentile(acc[3], total, 0.4) - p30))
      for (let c = 0; c < 4; c++) med[c][o] = percentile(acc[c], total, level)
    }
  }
  // De kleur van het weefsel: gemeten aan de cellen die niet lichter zijn dan
  // gewoon, want die zijn zeker geen reflectie.
  for (let i = 0; i < n; i++) {
    const q = ring[i]
    if (q < 0 || blatant[i]) continue
    const o = q * SECTORS + sector[i]
    if (!have[o] || (r[i] + g[i] + b[i]) / 3 > med[3][o] + 0.5 * spread[o]) continue
    hist[4][o * 256 + Math.min(255, Math.floor(cr[i] * 256))]++
    hist[5][o * 256 + Math.min(255, Math.floor(cb[i] * 256))]++
  }
  for (let q = 0; q < RINGS; q++) {
    for (let sec = 0; sec < SECTORS; sec++) {
      const o = q * SECTORS + sec
      if (!have[o]) continue
      const total = gather(q, sec, 4, 5)
      if (total < 12) {
        med[4][o] = med[5][o] = 1 / 3
        cSpread[o] = 0.05
        continue
      }
      let cs = 0
      for (let c = 4; c < NSTAT; c++) {
        med[c][o] = percentile(acc[c], total, 0.5)
        cs = Math.max(cs, (percentile(acc[c], total, 0.84) - percentile(acc[c], total, 0.16)) / 2)
      }
      cSpread[o] = Math.max(0.012, cs)
    }
  }
  // Lege vakken lenen van de dichtstbijzijnde ring in dezelfde taartpunt.
  for (let sec = 0; sec < SECTORS; sec++) {
    for (let q = 0; q < RINGS; q++) {
      const o = q * SECTORS + sec
      if (have[o]) continue
      let from = -1
      for (let d = 1; d < RINGS && from < 0; d++) {
        if (q - d >= 0 && have[(q - d) * SECTORS + sec]) from = (q - d) * SECTORS + sec
        else if (q + d < RINGS && have[(q + d) * SECTORS + sec]) from = (q + d) * SECTORS + sec
      }
      if (from < 0) continue
      for (let c = 0; c < NSTAT; c++) med[c][o] = med[c][from]
      spread[o] = spread[from]
      cSpread[o] = cSpread[from]
    }
  }

  // De cirkels van pupil en iris liggen nooit precies goed. Vergelijk daarom
  // met de lichtste van de ringen vlak ernaast; rond de pupilrand iets ruimer.
  const ref: Float32Array[] = []
  for (let c = 0; c < NSTAT; c++) ref.push(new Float32Array(NB))
  const refSpread = new Float32Array(NB)
  const outer = grid.pupilRings + Math.round(0.8 * (RINGS - grid.pupilRings))
  for (let sec = 0; sec < SECTORS; sec++) {
    for (let q = 0; q < RINGS; q++) {
      const w = Math.abs(q - grid.pupilRings) <= 2 ? 2 : 1
      let best = q
      for (let k = Math.max(0, q - w); k <= Math.min(RINGS - 1, q + w); k++) if (med[3][k * SECTORS + sec] > med[3][best * SECTORS + sec]) best = k
      const o = q * SECTORS + sec
      for (let c = 0; c < NSTAT; c++) ref[c][o] = med[c][best * SECTORS + sec]
      refSpread[o] = spread[best * SECTORS + sec]
    }
    // Helemaal buitenaan kan de ring zelf al vol ooglid of oogwit zitten. Daar
    // geldt het weefsel van iets verder naar binnen als maat, zodat ooglid en
    // oogwit tot aan de rand "te licht" zijn en als van buiten komend worden herkend.
    for (let q = Math.max(1, outer); q < RINGS; q++) {
      const o = q * SECTORS + sec
      const p = o - SECTORS
      if (ref[3][o] > ref[3][p]) {
        for (let c = 0; c < NSTAT; c++) ref[c][o] = ref[c][p]
        refSpread[o] = refSpread[p]
      }
    }
  }

  const excess = new Float32Array(n)
  const add = new Float32Array(n)
  const tHi = new Float32Array(n).fill(Infinity)
  const tMid = new Float32Array(n).fill(Infinity)
  const foreign = new Uint8Array(n)
  const cdist = new Float32Array(n)
  const sigma = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const q = ring[i]
    if (q < 0) continue
    const o = q * SECTORS + sector[i]
    const er = r[i] - ref[0][o]
    const eg = g[i] - ref[1][o]
    const eb = b[i] - ref[2][o]
    excess[i] = (er + eg + eb) / 3
    add[i] = Math.min(er, eg, eb)
    sigma[i] = refSpread[o]
    // Op het zwart van de pupil is weinig al duidelijk; op licht weefsel is meer nodig.
    tHi[i] = Math.max(2.2 * refSpread[o], 0.07 + 0.3 * ref[3][o])
    // Is de kleur bovendien vreemd voor deze plek (blauw of wit licht op bruin
    // of grijs weefsel), dan is een kleinere toename al genoeg. Niet vlak bij
    // de pupilrand: daar lopen zwart en weefsel door elkaar.
    const dOwn = Math.hypot(cr[i] - med[4][o], cb[i] - med[5][o])
    const dRef = Math.hypot(cr[i] - ref[4][o], cb[i] - ref[5][o])
    cdist[i] = Math.min(dOwn, dRef)
    if (q > grid.pupilRings + 2) {
      tMid[i] = Math.max(0.8 * refSpread[o], 0.04 + 0.15 * ref[3][o])
      if (cdist[i] > Math.max(0.07, 3 * cSpread[o])) foreign[i] = 1
    }
  }
  return { ...grid, excess, add, tHi, tMid, foreign, cdist, sigma, blatant, covered }
}

/** Sluiten (eerst verruimen, dan weer inkrimpen) met een vierkant van 2c+1. */
function closeMask(m: Uint8Array, w: number, h: number, c: number) {
  const f = new Float32Array(m.length)
  for (let i = 0; i < m.length; i++) f[i] = m[i]
  // Niet met nul vergelijken: de lopende som van boxBlur heeft afrondingsresten.
  const some = 0.2 / ((2 * c + 1) * (2 * c + 1))
  const wide = boxBlur(f, w, h, c)
  for (let i = 0; i < m.length; i++) f[i] = wide[i] > some ? 0 : 1
  // Inkrimpen = het omgekeerde verruimen; buiten het raster telt als "leeg".
  const inv = boxBlur(f, w, h, c)
  for (let i = 0; i < m.length; i++) if (inv[i] <= some) m[i] = 1
}

// ---------------------------------------------------------------------------
// Heel grote reflecties: een raam of de lucht over een groot deel van de iris,
// vaak met de wimpers er als donkere strepen in. De gewone maat ("lichter dan
// het weefsel in deze hoek van de iris") werkt daar niet, want de hele hoek IS
// reflectie. Kenmerk: over een flink gebied is bijna niets meer "gewoon": het
// is veel lichter dan het weefsel van de ring (de reflectie), of veel donkerder
// (wimpers en hun schaduw), en het lichte deel is niet warm van kleur zoals
// huid. Een net van lichte vezels heeft dat niet: daar is de ondergrond gewoon.
// ---------------------------------------------------------------------------

/** Kleinste en grootste deel van de iris dat zo'n reflectie mag beslaan. */
const BIG_MIN = 0.1
const BIG_MAX = 0.42
const BIG_BINS = 32
const BIG_WIN = 3
/** Zo veel lichter is het lichte deel dan het donkere, waar wimpers voor een reflectie hangen. */
const BIG_CONTRAST = 2.8

interface BigReflection {
  /** 1 = hoort bij de grote reflectie (per cel van het zoekraster). */
  mask: Uint8Array
  /** Deel van de iris. */
  fraction: number
}

function findBigReflection(grid: Grid, iris: Ellipse, log: string[]): BigReflection | null {
  const { gw, gh, s, x0, y0, r, g, b, ring } = grid
  const n = gw * gh
  // Het gewone weefsel per ring: de middelste helderheid van de hele ring.
  const rh = new Uint32Array(RINGS * 256)
  const rc = new Uint32Array(RINGS)
  const lum = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const q = ring[i]
    if (q < 0) continue
    lum[i] = (r[i] + g[i] + b[i]) / 3
    rh[q * 256 + Math.min(255, Math.floor(lum[i] * 256))]++
    rc[q]++
  }
  const med = new Float32Array(RINGS).fill(-1)
  for (let q = 0; q < RINGS; q++) if (rc[q] >= 40) med[q] = percentile(rh.subarray(q * 256, q * 256 + 256), rc[q], 0.5)
  // Per blokje een verdeling van de helderheid; daarna per venster van 5 x 5
  // blokjes het lichte en het donkere uiteinde daarvan.
  const first = grid.pupilRings + 2
  const cellR = (iris.rx + iris.ry) / 2 / s
  const bsz = Math.max(2, Math.round(0.012 * cellR))
  const bw = Math.ceil(gw / bsz)
  const bh = Math.ceil(gh / bsz)
  const hist = new Uint16Array(bw * bh * BIG_BINS)
  const bn = new Float32Array(bw * bh)
  const bm = new Float32Array(bw * bh)
  const bR = new Float32Array(bw * bh)
  const bB = new Float32Array(bw * bh)
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x
      const q = ring[i]
      if (q < first || med[q] < 0) continue
      const k = ((y / bsz) | 0) * bw + ((x / bsz) | 0)
      hist[k * BIG_BINS + Math.min(BIG_BINS - 1, Math.floor(lum[i] * BIG_BINS))]++
      bn[k]++
      bm[k] += med[q]
      if (lum[i] >= med[q] + Math.max(0.08, 0.35 * med[q])) {
        bR[k] += r[i]
        bB[k] += b[i]
      }
    }
  }
  /** 2 = licht met donkere strepen erin (wimpers voor een raam of de lucht): de kern. 1 = egaal licht. */
  const kind = new Uint8Array(bw * bh)
  const acc = new Uint32Array(BIG_BINS)
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      acc.fill(0)
      let cnt = 0
      let sm = 0
      let sR = 0
      let sB = 0
      for (let dy = -BIG_WIN; dy <= BIG_WIN; dy++) {
        const yy = by + dy
        if (yy < 0 || yy >= bh) continue
        for (let dx = -BIG_WIN; dx <= BIG_WIN; dx++) {
          const xx = bx + dx
          if (xx < 0 || xx >= bw) continue
          const k = yy * bw + xx
          if (!bn[k]) continue
          cnt += bn[k]
          sm += bm[k]
          sR += bR[k]
          sB += bB[k]
          for (let h = 0; h < BIG_BINS; h++) acc[h] += hist[k * BIG_BINS + h]
        }
      }
      if (cnt < 0.5 * (2 * BIG_WIN + 1) * (2 * BIG_WIN + 1) * bsz * bsz || !bn[by * bw + bx]) continue
      const m = sm / cnt
      const p10 = percentile(acc, cnt, 0.1)
      const p90 = percentile(acc, cnt, 0.9)
      // Huid (ooglid) is warm van kleur; het licht van een raam of de lucht niet.
      if (sR > 1.12 * sB) continue
      const cx = x0 + (bx + 0.5) * bsz * s
      const cy = y0 + (by + 0.5) * bsz * s
      // Aan de buitenrand van de iris hangen de echte wimpers en ligt de rand van het ooglid: geen kern.
      const inner = ellipseDistance(iris, cx, cy) < 0.9
      const streaked = p90 >= m + Math.max(0.08, 0.35 * m) && (p90 + 0.03) / (p10 + 0.03) >= BIG_CONTRAST
      if (streaked) kind[by * bw + bx] = inner ? 2 : 1
      else if (percentile(acc, cnt, 0.5) >= m + Math.max(0.08, 0.3 * m)) kind[by * bw + bx] = 1
    }
  }
  // Losse kernen (een holte tussen lichte vezels) vervallen.
  const nb = bw * bh
  {
    const seen = new Uint8Array(nb)
    const minBlocks = 0.004 * Math.PI * (cellR / bsz) * (cellR / bsz)
    for (let start = 0; start < nb; start++) {
      if (kind[start] !== 2 || seen[start]) continue
      const comp = [start]
      seen[start] = 1
      for (let h = 0; h < comp.length; h++) {
        const k = comp[h]
        const x = k % bw
        const y = (k - x) / bw
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx
            const yy = y + dy
            if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue
            const j = yy * bw + xx
            if (kind[j] === 2 && !seen[j]) {
              seen[j] = 1
              comp.push(j)
            }
          }
        }
      }
      if (comp.length < minBlocks) for (const k of comp) kind[k] = 1
    }
  }
  // Het gebied dat de kernen samen omspannen (met wat ruimte eromheen): alleen
  // daarbinnen telt ook wat overwegend licht is mee, als het aan een kern
  // vastzit. Lichte velden elders in de iris kunnen gewoon weefsel zijn.
  {
    const pts: number[][] = []
    for (let k = 0; k < nb; k++) if (kind[k] === 2) pts.push([k % bw, (k / bw) | 0])
    if (pts.length < 3) return null
    pts.sort((p, q) => p[0] - q[0] || p[1] - q[1])
    const cross = (o: number[], p: number[], q: number[]) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])
    const hull: number[][] = []
    for (const p of pts) {
      while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop()
      hull.push(p)
    }
    const lower = hull.length + 1
    for (let e = pts.length - 2; e >= 0; e--) {
      const p = pts[e]
      while (hull.length >= lower && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop()
      hull.push(p)
    }
    hull.pop()
    const margin = (0.09 * cellR) / bsz
    const near = (x: number, y: number): boolean => {
      let inside = hull.length >= 3
      let best = Infinity
      for (let e = 0; e < hull.length; e++) {
        const p = hull[e]
        const q = hull[(e + 1) % hull.length]
        if ((q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) < 0) inside = false
        const dx = q[0] - p[0]
        const dy = q[1] - p[1]
        const len2 = dx * dx + dy * dy
        let u = len2 > 0 ? ((x - p[0]) * dx + (y - p[1]) * dy) / len2 : 0
        u = u < 0 ? 0 : u > 1 ? 1 : u
        const d = Math.hypot(p[0] + u * dx - x, p[1] + u * dy - y)
        if (d < best) best = d
      }
      return inside || best <= margin
    }
    const queue: number[] = []
    for (let k = 0; k < nb; k++) if (kind[k] === 2) queue.push(k)
    for (let h = 0; h < queue.length; h++) {
      const k = queue[h]
      const x = k % bw
      for (const j of [x > 0 ? k - 1 : -1, x < bw - 1 ? k + 1 : -1, k - bw, k + bw]) {
        if (j < 0 || j >= nb || kind[j] !== 1) continue
        if (!near(j % bw, (j / bw) | 0)) continue
        kind[j] = 2
        queue.push(j)
      }
    }
  }
  const cand = new Uint8Array(n)
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x
      if (ring[i] >= first && kind[((y / bsz) | 0) * bw + ((x / bsz) | 0)] === 2) cand[i] = 1
    }
  }

  // Aaneengesloten gebieden; alleen een groot gebied dat diep in de iris ligt telt.
  const label = new Int32Array(n)
  let best: number[] | null = null
  for (let start = 0; start < n; start++) {
    if (!cand[start] || label[start]) continue
    const cells = [start]
    label[start] = 1
    let deep = 0
    for (let h = 0; h < cells.length; h++) {
      const i = cells[h]
      const x = i % gw
      const y = (i - x) / gw
      if (ellipseDistance(iris, x0 + (x + 0.5) * s, y0 + (y + 0.5) * s) < 0.8) deep++
      if (x > 0 && cand[i - 1] && !label[i - 1]) { label[i - 1] = 1; cells.push(i - 1) }
      if (x < gw - 1 && cand[i + 1] && !label[i + 1]) { label[i + 1] = 1; cells.push(i + 1) }
      if (y > 0 && cand[i - gw] && !label[i - gw]) { label[i - gw] = 1; cells.push(i - gw) }
      if (y < gh - 1 && cand[i + gw] && !label[i + gw]) { label[i + gw] = 1; cells.push(i + gw) }
    }
    const fraction = cells.length / grid.insideCount
    if (fraction < 0.03) continue
    log.push(`groot gebied: ${(fraction * 100).toFixed(1)}% van de iris, ${((deep / cells.length) * 100).toFixed(0)}% diep`)
    if (deep < 0.35 * cells.length) continue
    if (!best || cells.length > best.length) best = cells
  }
  if (!best) return null
  const mask = new Uint8Array(n)
  for (const i of best) mask[i] = 1
  // Wimpers en spleten in de reflectie horen erbij.
  closeMask(mask, gw, gh, Math.max(2, Math.round(0.04 * cellR)))
  let count = 0
  for (let i = 0; i < n; i++) {
    if (ring[i] < 0) mask[i] = 0
    else if (mask[i]) count++
  }
  const fraction = count / grid.insideCount
  if (fraction < BIG_MIN) {
    log.push(`groot gebied van ${(fraction * 100).toFixed(1)}%: klein genoeg voor de gewone weg`)
    return null
  }
  if (fraction > BIG_MAX) {
    log.push(`groot gebied van ${(fraction * 100).toFixed(1)}%: te groot om eerlijk te herstellen`)
    return null
  }
  log.push(`GROTE REFLECTIE: ${(fraction * 100).toFixed(1)}% van de iris`)
  return { mask, fraction }
}

export function detectReflections(src: Raster, geom: EyeGeometry, exclude?: ExcludeMask, debug?: DetectDebug): DetectedReflections | null {
  const grid = buildGrid(src, geom, exclude)
  if (!grid || grid.insideCount < 50) return null
  const log: string[] = []
  // Een heel grote reflectie eerst: die telt daarna niet mee als "weefsel",
  // zodat ze de maat voor de rest van de iris niet bederft.
  const big = findBigReflection(grid, geom.iris, log)
  const inIris = grid.ring
  if (big) {
    grid.ring = inIris.slice()
    for (let i = 0; i < big.mask.length; i++) {
      if (!big.mask[i]) continue
      grid.ring[i] = -1
      grid.insideCount--
    }
  }
  const A = analyse(grid)
  const { gw, gh, s, x0, y0, ring, excess, add, tHi, tMid, foreign, cdist, sigma } = A
  const iris = geom.iris
  const n = gw * gh
  const at = (bx0: number, by0: number, bx1: number, by1: number) => `(${x0 + Math.round(((bx0 + bx1) / 2) * s)},${y0 + Math.round(((by0 + by1) / 2) * s)})`

  // Voor het uitbreiden: de toename zonder de fijne structuur van de iris.
  const smooth = boxBlur(excess, gw, gh, 3)

  // Uitgebeten wit is (bijna) altijd een reflectie, ook op een heel lichte
  // iris waar het maar weinig boven het weefsel uitsteekt.
  const wh = new Uint32Array(256)
  for (let i = 0; i < n; i++) if (ring[i] >= 0) wh[Math.min(255, Math.floor(Math.min(A.r[i], A.g[i], A.b[i]) * 256))]++
  const tWhite = Math.min(0.86, Math.max(0.72, 0.9 * percentile(wh, grid.insideCount, 0.9998)))

  // Kernen. 1 = duidelijk lichter dan het weefsel ter plaatse, 2 = uitgebeten
  // wit, 3 = wat lichter en vreemd van kleur.
  const seed = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (ring[i] < 0) continue
    if ((excess[i] >= tHi[i] || (A.blatant[i] && excess[i] > 2 * sigma[i])) && add[i] > -0.04) {
      seed[i] = 1
    } else if (excess[i] >= tMid[i] && add[i] > -0.01 && foreign[i]) {
      seed[i] = 3
    } else {
      const mn = Math.min(A.r[i], A.g[i], A.b[i])
      const mx = Math.max(A.r[i], A.g[i], A.b[i])
      if (mn >= tWhite && mx - mn <= 0.22 * mx && excess[i] > 0.08) seed[i] = 2
    }
  }

  const neighbours = (i: number, visit: (k: number) => void) => {
    const x = i % gw
    const y = (i - x) / gw
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy
      if (yy < 0 || yy >= gh) continue
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx
        if (xx < 0 || xx >= gw || (dx === 0 && dy === 0)) continue
        visit(yy * gw + xx)
      }
    }
  }
  const touchesOutside = (i: number): boolean => {
    const x = i % gw
    const y = (i - x) / gw
    if (x === 0 || y === 0 || x === gw - 1 || y === gh - 1) return true
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inIris[i + dy * gw + dx] < 0 || rim[i + dy * gw + dx]) return true
    return false
  }

  // Wat aan de buitenrand van de iris vastzit en lichter is, is oogwit, ooglid
  // of de waas van de irisrand. Die kernen vervallen (alleen in de buitenste
  // strook, zodat een reflectie die er toevallig aan raakt blijft bestaan) en
  // tellen verder als "buiten".
  const rim = A.covered.slice()
  for (let i = 0; i < n; i++) if (rim[i]) seed[i] = 0
  {
    const inBand = (i: number): boolean => {
      const x = i % gw
      const y = (i - x) / gw
      return ellipseDistance(iris, x0 + (x + 0.5) * s, y0 + (y + 0.5) * s) > 0.93
    }
    const queue: number[] = []
    for (let i = 0; i < n; i++) {
      if (seed[i] && inBand(i) && touchesOutside(i)) {
        rim[i] = 1
        queue.push(i)
      }
    }
    while (queue.length) {
      neighbours(queue.pop()!, (k) => {
        if (!seed[k] || rim[k] || !inBand(k)) return
        rim[k] = 1
        queue.push(k)
      })
    }
    for (let i = 0; i < n; i++) if (rim[i]) seed[i] = 0
  }

  // --- Stap 1: massieve kernen, elk uitgebreid tot waar de gloed is weggezakt.
  const label = new Int32Array(n)
  const region = new Uint8Array(n)
  const dist = new Int32Array(n)
  let nextId = 0
  for (let start = 0; start < n; start++) {
    if (!seed[start] || label[start]) continue
    const id = ++nextId
    const cells: number[] = [start]
    let sumE = 0
    label[start] = id
    for (let h = 0; h < cells.length; h++) {
      const i = cells[h]
      sumE += excess[i]
      neighbours(i, (k) => {
        if (seed[k] && !label[k]) {
          label[k] = id
          cells.push(k)
        }
      })
    }
    // Massief: er moet een cel zijn die helemaal door de kern is omringd.
    // Losse lichte vezels en ruispixels vallen hierdoor af.
    let solid = false
    for (let h = 0; h < cells.length && !solid; h++) {
      const i = cells[h]
      const x = i % gw
      const y = (i - x) / gw
      if (x < 1 || y < 1 || x >= gw - 1 || y >= gh - 1) continue
      solid = true
      for (let dy = -1; dy <= 1 && solid; dy++) for (let dx = -1; dx <= 1; dx++) if (label[i + dy * gw + dx] !== id) solid = false
    }
    if (!solid) continue

    // Uitbreiden over de gloed: alleen "bergafwaarts" (zodat de vlek niet een
    // lichte vezel ernaast in klimt) en niet verder dan bij de grootte past.
    const peak = sumE / cells.length
    const reach = Math.max(4, Math.round(0.35 * Math.sqrt(cells.length)))
    for (const i of cells) {
      region[i] = 1
      dist[i] = 0
    }
    const queue = cells.slice()
    for (let h = 0; h < queue.length; h++) {
      const i = queue[h]
      if (dist[i] >= reach) continue
      neighbours(i, (k) => {
        if (region[k] || ring[k] < 0 || rim[k]) return
        const tLo = Math.max(0.045, sigma[k], 0.15 * peak)
        if (smooth[k] < tLo || smooth[k] > smooth[i] + 0.003) return
        region[k] = 1
        dist[k] = dist[i] + 1
        queue.push(k)
      })
    }
  }

  // --- Stap 2: elke aaneengesloten vlek beoordelen.
  // Marge om een vlek: een vast stukje, plus meer naarmate de vlek groter is
  // (een groot raam heeft een brede waas om zich heen).
  const cellR = (iris.rx + iris.ry) / 2 / s
  const baseMargin = Math.max(3, Math.round(0.012 * cellR))
  const maxMargin = Math.max(baseMargin, Math.round(0.035 * cellR))
  interface Blob {
    cells: number[]
    /** 2 = zeker een reflectie, 1 = alleen als ze bij een zekere reflectie hoort. */
    status: number
    margin: number
  }
  const blobs: Blob[] = []
  const blobOf = new Int32Array(n)
  for (let start = 0; start < n; start++) {
    if (!region[start] || blobOf[start]) continue
    const cells: number[] = [start]
    blobOf[start] = -1
    let bx0 = gw
    let by0 = gh
    let bx1 = -1
    let by1 = -1
    let seeds = 0
    let sumE = 0
    let sumHi = 0
    let sumMid = 0
    let sumC = 0
    let nForeign = 0
    let onEdge = 0
    let perimeter = 0
    let seedBorder = 0
    let seedContact = 0
    let contact = 0
    for (let h = 0; h < cells.length; h++) {
      const i = cells[h]
      const x = i % gw
      const y = (i - x) / gw
      if (x < bx0) bx0 = x
      if (x > bx1) bx1 = x
      if (y < by0) by0 = y
      if (y > by1) by1 = y
      if (ellipseDistance(iris, x0 + (x + 0.5) * s, y0 + (y + 0.5) * s) > 0.95) onEdge++
      let border = false
      let seedEdge = false
      neighbours(i, (k) => {
        if (region[k]) {
          if (!blobOf[k]) {
            blobOf[k] = -1
            cells.push(k)
          }
        } else {
          border = true
        }
        if (!seed[k]) seedEdge = true
      })
      if (border) perimeter++
      if (touchesOutside(i)) contact++
      if (seed[i]) {
        seeds++
        sumE += excess[i]
        // Uitgebeten wit kan niet lichter: daar geldt een vaste, lagere eis.
        sumHi += seed[i] === 2 || A.blatant[i] || Math.min(A.r[i], A.g[i], A.b[i]) >= tWhite ? Math.min(tHi[i], 0.22) : tHi[i]
        sumMid += Math.min(tHi[i], tMid[i])
        sumC += cdist[i]
        if (foreign[i]) nForeign++
        if (touchesOutside(i)) seedContact++
        else if (seedEdge) seedBorder++
      }
    }
    const where = `${at(bx0, by0, bx1, by1)} cellen=${cells.length} [contact ${contact}/${perimeter} kern ${seedContact}/${seedContact + seedBorder}]`
    if (cells.length > grid.insideCount * 0.25) {
      log.push(`${where}: te groot`)
      continue
    }
    // Een reflectie is een eiland IN de iris. Wat grotendeels op de buitenrand
    // ligt of over een breed front van buiten komt, is ooglid, wimper of oogwit.
    if (onEdge > cells.length * 0.5 || seedContact > 0.15 * (seedContact + seedBorder)) {
      log.push(`${where}: van buiten (rand ${onEdge}/${cells.length}, contact ${seedContact}/${seedContact + seedBorder})`)
      continue
    }

    // De omgeving: wat die zelf al boven het gewone weefsel uitsteekt, hoe
    // onrustig ze is, en hoe vreemd van kleur ze zelf al is.
    const pad = Math.max(4, Math.round(Math.max(bx1 - bx0 + 1, by1 - by0 + 1) * 0.5))
    const lh = new Uint32Array(512)
    const ch = new Uint32Array(256)
    let lc = 0
    for (let y = Math.max(0, by0 - pad); y <= Math.min(gh - 1, by1 + pad); y++) {
      for (let x = Math.max(0, bx0 - pad); x <= Math.min(gw - 1, bx1 + pad); x++) {
        const k = y * gw + x
        if (region[k] || seed[k] || ring[k] < 0 || rim[k]) continue
        lh[Math.max(0, Math.min(511, Math.floor((excess[k] + 1) * 256)))]++
        ch[Math.min(255, Math.floor(cdist[k] * 256))]++
        lc++
      }
    }
    const bg = lc > 8 ? Math.max(0, percentile(lh, lc, 0.5) * 2 - 1) : 0
    const spread = lc > 8 ? percentile(lh, lc, 0.84) * 2 - 1 - (percentile(lh, lc, 0.5) * 2 - 1) : 0
    const colourBg = lc > 8 ? percentile(ch, lc, 0.84) : 0
    const rise = sumE / seeds - bg
    const colour = sumC / seeds
    const mostlyForeign = nForeign > 0.5 * seeds
    // Zeker: de vlek steekt duidelijk boven haar omgeving uit, ook gemeten naar
    // hoe onrustig die omgeving zelf is (lichte vezels zijn geen reflectie).
    // Of: ze is ook vreemd van kleur, veel vreemder dan haar omgeving ooit is;
    // dan mag het verschil in helderheid kleiner zijn.
    const byLight = rise >= Math.max((1.15 * sumHi) / seeds, 3.5 * spread)
    const byColour = mostlyForeign && colour >= Math.max(0.1, 3 * colourBg) && rise >= Math.max(sumMid / seeds, 2 * spread)
    // Misschien: een beetje lichter en vreemd van kleur (een raam dat half
    // doorzichtig over het weefsel ligt). Telt alleen naast een zekere reflectie.
    const maybe = mostlyForeign && colour >= 0.07 && rise >= (0.8 * sumMid) / seeds
    const numbers = `stijging ${rise.toFixed(3)} (nodig ${(sumHi / seeds).toFixed(3)} / ${(sumMid / seeds).toFixed(3)}), onrust ${spread.toFixed(3)}, kleur ${colour.toFixed(3)} tegen ${colourBg.toFixed(3)}, vreemd ${nForeign}/${seeds}`
    if (!byLight && !byColour && !maybe) {
      log.push(`${where}: te weinig verschil met de omgeving; ${numbers}`)
      continue
    }
    // Een reflectie is een vlak. Een groot gebied dat bijna alleen uit rand
    // bestaat is een net van lichte vezels, hoe licht ook.
    if (seeds >= 400 && seedBorder + seedContact > 0.6 * seeds && !mostlyForeign) {
      log.push(`${where}: een net van lichte vezels, geen vlak (rand ${seedBorder + seedContact} van ${seeds}); ${numbers}`)
      continue
    }
    const margin = Math.min(maxMargin, Math.round(baseMargin + 0.12 * Math.sqrt(cells.length)))
    const status = byLight || byColour ? 2 : 1
    log.push(`${where}: ${status === 2 ? 'REFLECTIE' : 'misschien'}${byLight ? '' : ' (kleur)'}; ${numbers}; marge ${margin}`)
    blobs.push({ cells, status, margin })
    for (const i of cells) blobOf[i] = blobs.length
  }

  // De heel grote reflectie doet verder mee als een gewone, zekere vlek.
  if (big) {
    const cells: number[] = []
    for (let i = 0; i < n; i++) {
      if (!big.mask[i]) continue
      cells.push(i)
      region[i] = 1
    }
    blobs.push({ cells, status: 2, margin: maxMargin })
  }

  // Een "misschien" vlak naast een zekere reflectie hoort erbij: een raam met
  // spijlen of wimperschaduwen ervoor is een reflectie, niet een rij losse.
  const link = Math.max(3, Math.round((0.06 * (iris.rx + iris.ry)) / 2 / s))
  // Ligt er een aangenomen cel binnen het blok van boxBlur? (Niet met nul
  // vergelijken: de lopende som heeft afrondingsresten.)
  const touch = (r: number) => 0.2 / ((2 * r + 1) * (2 * r + 1))
  const accepted = new Float32Array(n)
  for (let round = 0; round < 12; round++) {
    let any = false
    accepted.fill(0)
    for (const b of blobs) if (b.status === 2) for (const i of b.cells) accepted[i] = 1
    const near = boxBlur(accepted, gw, gh, link)
    for (const b of blobs) {
      if (b.status !== 1) continue
      for (const i of b.cells) {
        if (near[i] > touch(link)) {
          b.status = 2
          // Een flauwe ruit heeft een vage rand: ruim nemen.
          b.margin = maxMargin
          any = true
          break
        }
      }
    }
    if (!any) break
  }

  // Vlak naast een zekere reflectie hoort ook wat maar een beetje lichter en
  // vreemd van kleur is erbij: de flauwe uitlopers van hetzelfde raam.
  const faint: number[] = []
  {
    accepted.fill(0)
    for (const b of blobs) if (b.status === 2) for (const i of b.cells) accepted[i] = 1
    const near = boxBlur(accepted, gw, gh, link)
    const closeR = Math.max(2, link >> 1)
    const close = boxBlur(accepted, gw, gh, closeR)
    const cand = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      if (near[i] <= touch(link) || region[i] || ring[i] < 0 || rim[i]) continue
      if (foreign[i] && add[i] > -0.02 && smooth[i] >= 0.4 * tMid[i]) cand[i] = 1
      // Smalle lichte strepen (een ruit tussen wimperschaduwen) zijn te dun
      // voor een eigen kern, maar horen zo dicht bij een reflectie er wel bij.
      else if ((seed[i] === 1 || seed[i] === 2) && close[i] > touch(closeR)) faint.push(i)
    }
    // Alleen wat aan een stuk aan een aangenomen vlek vastzit.
    const queue: number[] = []
    for (const b of blobs) if (b.status === 2) for (const i of b.cells) queue.push(i)
    for (let h = 0; h < queue.length; h++) {
      neighbours(queue[h], (k) => {
        if (!cand[k]) return
        cand[k] = 0
        faint.push(k)
        queue.push(k)
      })
    }
  }

  // Een grote reflectie (raam) heeft een brede, flauwe waas om zich heen die
  // ver onder de gewone drempel zakt. Die hoort erbij: anders blijft er na het
  // herstellen een bleke rand staan. Alleen "bergafwaarts" vanaf de vlek, en
  // niet verder dan een klein stuk van de iris.
  {
    const bigCells = 0.01 * grid.insideCount
    const haloReach = Math.round(0.14 * cellR)
    const halo = new Uint8Array(n)
    for (const b of blobs) {
      if (b.status !== 2 || b.cells.length < bigCells) continue
      let sumE = 0
      let ns = 0
      for (const i of b.cells) {
        if (!seed[i]) continue
        sumE += excess[i]
        ns++
      }
      const tHalo = Math.max(0.04, (0.1 * sumE) / Math.max(1, ns))
      const queue: number[] = []
      for (const i of b.cells) {
        dist[i] = 0
        queue.push(i)
      }
      for (let h = 0; h < queue.length; h++) {
        const i = queue[h]
        if (dist[i] >= haloReach) continue
        neighbours(i, (k) => {
          if (region[k] || halo[k] || ring[k] < 0 || rim[k]) return
          if (smooth[k] < tHalo || (ring[i] >= 0 && smooth[k] > smooth[i] + 0.003) || add[k] < -0.03) return
          halo[k] = 1
          dist[k] = dist[i] + 1
          queue.push(k)
          faint.push(k)
        })
      }
    }
  }

  const out = new Uint8Array(n)
  for (const i of faint) {
    const x = i % gw
    const y = (i - x) / gw
    const d = baseMargin
    for (let yy = Math.max(0, y - d); yy <= Math.min(gh - 1, y + d); yy++) for (let xx = Math.max(0, x - d); xx <= Math.min(gw - 1, x + d); xx++) if ((xx - x) * (xx - x) + (yy - y) * (yy - y) <= d * d + d) out[yy * gw + xx] = 1
  }
  let count = 0
  for (const b of blobs) {
    if (b.status !== 2) continue
    count++
    const d = b.margin
    for (const i of b.cells) {
      const x = i % gw
      const y = (i - x) / gw
      // Alleen randcellen hoeven het hele blok te vullen.
      if (x > 0 && y > 0 && x < gw - 1 && y < gh - 1 && region[i - 1] && region[i + 1] && region[i - gw] && region[i + gw]) {
        out[i] = 1
        continue
      }
      const ya = Math.max(0, y - d)
      const yb = Math.min(gh - 1, y + d)
      const xa = Math.max(0, x - d)
      const xb = Math.min(gw - 1, x + d)
      for (let yy = ya; yy <= yb; yy++) {
        for (let xx = xa; xx <= xb; xx++) {
          // Afgeronde hoeken.
          if ((xx - x) * (xx - x) + (yy - y) * (yy - y) <= d * d + d) out[yy * gw + xx] = 1
        }
      }
    }
  }
  // Gaten en spleten tussen de gevonden vlekken dichtmaken.
  if (count) closeMask(out, gw, gh, Math.max(2, Math.round((0.025 * (iris.rx + iris.ry)) / 2 / s)))
  // Buiten de iris (of achter ooglid en wimpers) valt niets te herstellen: daar
  // is geen irisweefsel om na te maken, en het wordt later toch weggesneden.
  for (let i = 0; i < n; i++) if (inIris[i] < 0) out[i] = 0
  if (debug) Object.assign(debug, { gw, gh, s, x0, y0, seed, out, log, A, big: big?.mask })
  if (!count) return null

  // Terug naar fotopixels, krap om de gevonden vlekken.
  let mx0 = gw
  let my0 = gh
  let mx1 = -1
  let my1 = -1
  for (let i = 0; i < n; i++) {
    if (!out[i]) continue
    const x = i % gw
    const y = (i - x) / gw
    if (x < mx0) mx0 = x
    if (x > mx1) mx1 = x
    if (y < my0) my0 = y
    if (y > my1) my1 = y
  }
  const px0 = x0 + mx0 * s
  const py0 = y0 + my0 * s
  const width = Math.min(src.width, x0 + (mx1 + 1) * s) - px0
  const height = Math.min(src.height, y0 + (my1 + 1) * s) - py0
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const gy = my0 + Math.floor(y / s)
    for (let x = 0; x < width; x++) {
      if (out[gy * gw + mx0 + Math.floor(x / s)]) data[y * width + x] = 255
    }
  }
  return { mask: { x: px0, y: py0, width, height, data }, count }
}
