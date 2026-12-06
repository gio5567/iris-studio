// Uitlijnen van twee foto's van hetzelfde oog. Als de scherpstelling verandert,
// verschuift het beeld een beetje, wordt het iets groter of kleiner en kan het
// licht draaien. Dat is samen een "gelijkvormigheidstransformatie" (verschuiving,
// schaal, draaiing). Die wordt van grof naar fijn geschat op verkleinde
// helderheidsbeelden. Puur rekenwerk, geen DOM.

import type { Raster } from '../core/types'

/**
 * Hoe een foto ten opzichte van de referentiefoto ligt. Een punt p in de
 * referentie (pixelmidden = index + 0.5) hoort in de foto bij
 *   midden + scale * R(rotation) * (p - midden) + (dx, dy)
 * met midden = (breedte / 2, hoogte / 2).
 */
export interface StackTransform {
  /** Verschuiving in pixels. */
  dx: number
  dy: number
  /** Vergroting (1 = even groot). */
  scale: number
  /** Draaiing in radialen. */
  rotation: number
  /** Hoe goed de foto's na uitlijnen op elkaar passen (1 = perfect, onder 0.5 = past niet). */
  score: number
}

export const IDENTITY_TRANSFORM: StackTransform = { dx: 0, dy: 0, scale: 1, rotation: 0, score: 1 }

export interface Level {
  w: number
  h: number
  /** Volledige pixels per pixel van dit niveau. */
  factor: number
  data: Float32Array
}

/** Helderheid (sRGB-gecodeerd, 0..1), gemiddeld over blokjes van f x f pixels. */
export function lumaLevel(r: Raster, f: number): Level {
  const w = Math.floor(r.width / f)
  const h = Math.floor(r.height / f)
  const data = new Float32Array(w * h)
  const src = r.data
  const norm = 1 / (65535 * f * f)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let yy = 0; yy < f; yy++) {
        let i = ((y * f + yy) * r.width + x * f) * 4
        for (let xx = 0; xx < f; xx++, i += 4) s += 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]
      }
      data[y * w + x] = s * norm
    }
  }
  return { w, h, factor: f, data }
}

function halve(l: Level): Level {
  const w = l.w >> 1
  const h = l.h >> 1
  const data = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const r0 = y * 2 * l.w
    const r1 = r0 + l.w
    for (let x = 0; x < w; x++) {
      const i = x * 2
      data[y * w + x] = 0.25 * (l.data[r0 + i] + l.data[r0 + i + 1] + l.data[r1 + i] + l.data[r1 + i + 1])
    }
  }
  return { w, h, factor: l.factor * 2, data }
}

/** Piramide van fijn (index 0) naar grof. Het grofste niveau is ongeveer 40 tot 80 pixels klein. */
export function buildPyramid(r: Raster): Level[] {
  const base = Math.max(r.width, r.height) > 1600 ? 2 : 1
  const levels = [lumaLevel(r, base)]
  while (Math.min(levels[levels.length - 1].w, levels[levels.length - 1].h) >= 80 && levels.length < 8) {
    levels.push(halve(levels[levels.length - 1]))
  }
  return levels
}

/** Genormaliseerde kruiscorrelatie bij een hele verschuiving (in pixels van dit niveau). */
function znccShift(ref: Level, frm: Level, sx: number, sy: number): number {
  const x0 = Math.max(0, -sx)
  const x1 = Math.min(ref.w, frm.w - sx)
  const y0 = Math.max(0, -sy)
  const y1 = Math.min(ref.h, frm.h - sy)
  const n = (x1 - x0) * (y1 - y0)
  if (n < 0.35 * ref.w * ref.h) return -1
  let sa = 0
  let sb = 0
  let saa = 0
  let sbb = 0
  let sab = 0
  for (let y = y0; y < y1; y++) {
    const ra = y * ref.w
    const rb = (y + sy) * frm.w + sx
    for (let x = x0; x < x1; x++) {
      const a = ref.data[ra + x]
      const b = frm.data[rb + x]
      sa += a
      sb += b
      saa += a * a
      sbb += b * b
      sab += a * b
    }
  }
  const va = saa - (sa * sa) / n
  const vb = sbb - (sb * sb) / n
  if (va <= 1e-12 || vb <= 1e-12) return 0
  return (sab - (sa * sb) / n) / Math.sqrt(va * vb)
}

interface Params {
  a: number
  b: number
  tx: number
  ty: number
  gain: number
  bias: number
}

function solve(A: Float64Array, rhs: Float64Array, n: number): Float64Array | null {
  const M = A.slice()
  const x = rhs.slice()
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[p * n + c])) p = r
    if (Math.abs(M[p * n + c]) < 1e-14) return null
    if (p !== c) {
      for (let k = 0; k < n; k++) {
        const t = M[c * n + k]
        M[c * n + k] = M[p * n + k]
        M[p * n + k] = t
      }
      const t = x[c]
      x[c] = x[p]
      x[p] = t
    }
    for (let r = c + 1; r < n; r++) {
      const f = M[r * n + c] / M[c * n + c]
      if (f === 0) continue
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k]
      x[r] -= f * x[c]
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    let s = x[c]
    for (let k = c + 1; k < n; k++) s -= M[c * n + k] * x[k]
    x[c] = s / M[c * n + c]
  }
  return x
}

function gradients(l: Level): { gx: Float32Array; gy: Float32Array } {
  const { w, h, data } = l
  const gx = new Float32Array(w * h)
  const gy = new Float32Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      gx[i] = 0.5 * (data[i + 1] - data[i - 1])
      gy[i] = 0.5 * (data[i + w] - data[i - w])
    }
  }
  return { gx, gy }
}

/**
 * Verfijn de transformatie op een niveau (Gauss-Newton, met helderheidsverschil
 * als extra onbekenden en minder gewicht voor uitschieters zoals een knipperend ooglid).
 * Geeft de kruiscorrelatie na afloop terug.
 */
function refine(ref: Level, frm: Level, p: Params, cx: number, cy: number, maxIter: number): number {
  const { w, h } = ref
  const r = ref.factor
  const { gx, gy } = gradients(frm)
  const Ln = Math.max(w, h) / 2
  const step = Math.max(1, Math.ceil(Math.sqrt((w * h) / 350000)))
  const A = new Float64Array(36)
  const g = new Float64Array(6)
  const J = new Float64Array(6)
  let huber = Infinity
  let score = 0
  for (let it = 0; it <= maxIter; it++) {
    A.fill(0)
    g.fill(0)
    let se = 0
    let n = 0
    let sa = 0
    let sb = 0
    let saa = 0
    let sbb = 0
    let sab = 0
    for (let y = 2; y < h - 2; y += step) {
      const py = (y + 0.5) * r - cy
      for (let x = 2; x < w - 2; x += step) {
        const pxr = (x + 0.5) * r - cx
        const u = (cx + p.a * pxr - p.b * py + p.tx) / r - 0.5
        const v = (cy + p.b * pxr + p.a * py + p.ty) / r - 0.5
        if (!(u >= 1 && v >= 1 && u < frm.w - 2 && v < frm.h - 2)) continue
        const iu = Math.floor(u)
        const iv = Math.floor(v)
        const fu = u - iu
        const fv = v - iv
        const i = iv * frm.w + iu
        const w00 = (1 - fu) * (1 - fv)
        const w10 = fu * (1 - fv)
        const w01 = (1 - fu) * fv
        const w11 = fu * fv
        const F = frm.data[i] * w00 + frm.data[i + 1] * w10 + frm.data[i + frm.w] * w01 + frm.data[i + frm.w + 1] * w11
        const Fx = gx[i] * w00 + gx[i + 1] * w10 + gx[i + frm.w] * w01 + gx[i + frm.w + 1] * w11
        const Fy = gy[i] * w00 + gy[i + 1] * w10 + gy[i + frm.w] * w01 + gy[i + frm.w + 1] * w11
        const R = ref.data[y * w + x]
        const e = F - (p.gain * R + p.bias)
        sa += R
        sb += F
        saa += R * R
        sbb += F * F
        sab += R * F
        se += e * e
        n++
        const ae = Math.abs(e)
        const wt = ae <= huber ? 1 : huber / ae
        const dx = pxr / r / Ln
        const dy = py / r / Ln
        J[0] = Fx * dx + Fy * dy
        J[1] = -Fx * dy + Fy * dx
        J[2] = Fx
        J[3] = Fy
        J[4] = -R
        J[5] = -1
        for (let a = 0; a < 6; a++) {
          const ja = J[a] * wt
          g[a] -= ja * e
          for (let b = a; b < 6; b++) A[a * 6 + b] += ja * J[b]
        }
      }
    }
    if (n < 50) return 0
    const va = saa - (sa * sa) / n
    const vb = sbb - (sb * sb) / n
    score = va > 1e-12 && vb > 1e-12 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : 0
    if (it === maxIter) break
    huber = 2 * Math.sqrt(se / n) + 1e-6
    for (let a = 0; a < 6; a++) for (let b = 0; b < a; b++) A[a * 6 + b] = A[b * 6 + a]
    // Een heel klein beetje demping houdt het stelsel oplosbaar op egale beelden.
    for (let a = 0; a < 6; a++) A[a * 6 + a] *= 1.0001
    const d = solve(A, g, 6)
    if (!d) break
    p.a += d[0] / Ln
    p.b += d[1] / Ln
    p.tx += d[2] * r
    p.ty += d[3] * r
    p.gain += d[4]
    p.bias += d[5]
    if (Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]), Math.abs(d[3])) < 0.002) {
      maxIter = it + 1 // nog een ronde om de score bij te werken
    }
  }
  return score
}

/**
 * Schat hoe `frame` ten opzichte van `ref` ligt. Beide piramides komen van
 * `buildPyramid` op even grote foto's (fullW x fullH).
 */
export function estimateTransform(ref: Level[], frame: Level[], fullW: number, fullH: number, onProgress?: (f: number) => void): StackTransform {
  const cx = fullW / 2
  const cy = fullH / 2
  const top = ref.length - 1
  // 1. Grof: zoek de beste hele verschuiving op het kleinste beeld (tot ruim een derde van het beeld).
  const cr = ref[top]
  const cf = frame[top]
  const rx = Math.floor(cr.w * 0.35)
  const ry = Math.floor(cr.h * 0.35)
  let best = -2
  let bx = 0
  let by = 0
  for (let sy = -ry; sy <= ry; sy++) {
    for (let sx = -rx; sx <= rx; sx++) {
      // Lichte voorkeur voor weinig verschuiving, tegen toevallige treffers.
      const c = znccShift(cr, cf, sx, sy) - 0.03 * (Math.abs(sx) / (rx + 1) + Math.abs(sy) / (ry + 1))
      if (c > best) {
        best = c
        bx = sx
        by = sy
      }
    }
  }
  const p: Params = { a: 1, b: 0, tx: bx * cr.factor, ty: by * cr.factor, gain: 1, bias: 0 }
  onProgress?.(0.1)
  // 2. Van grof naar fijn verfijnen.
  let coarseScore = 0
  const scoreLevel = Math.max(0, top - 1)
  for (let l = top; l >= 0; l--) {
    const s = refine(ref[l], frame[l], p, cx, cy, l === 0 ? 12 : 30)
    if (l === scoreLevel) coarseScore = s
    onProgress?.(0.1 + (0.9 * (top - l + 1)) / (top + 1))
  }
  const scale = Math.hypot(p.a, p.b)
  const rotation = Math.atan2(p.b, p.a)
  let score = coarseScore
  if (!(scale > 0.8 && scale < 1.25) || Math.abs(rotation) > 0.3 || !Number.isFinite(p.tx + p.ty)) score = 0
  return { dx: p.tx, dy: p.ty, scale, rotation, score }
}

/**
 * Bemonster een foto volgens de transformatie, zodat hij precies op de
 * referentie past (bicubisch, zodat er zo min mogelijk scherpte verloren gaat).
 * Schrijft RGBA naar `out`; pixels buiten de foto krijgen de dichtstbijzijnde randpixel.
 */
export function warpRaster(src: Raster, t: StackTransform, out: Uint16Array, onProgress?: (f: number) => void): void {
  const W = src.width
  const H = src.height
  const s = src.data
  const a = t.scale * Math.cos(t.rotation)
  const b = t.scale * Math.sin(t.rotation)
  const cx = W / 2
  const cy = H / 2
  const wx = new Float64Array(4)
  const wy = new Float64Array(4)
  const cubic = (f: number, w: Float64Array) => {
    const f2 = f * f
    const f3 = f2 * f
    w[0] = -0.5 * f3 + f2 - 0.5 * f
    w[1] = 1.5 * f3 - 2.5 * f2 + 1
    w[2] = -1.5 * f3 + 2 * f2 + 0.5 * f
    w[3] = 0.5 * f3 - 0.5 * f2
  }
  for (let y = 0; y < H; y++) {
    const py = y + 0.5 - cy
    let u = cx + a * (0.5 - cx) - b * py + t.dx - 0.5
    let v = cy + b * (0.5 - cx) + a * py + t.dy - 0.5
    let o = y * W * 4
    for (let x = 0; x < W; x++, u += a, v += b, o += 4) {
      const iu = Math.floor(u)
      const iv = Math.floor(v)
      cubic(u - iu, wx)
      cubic(v - iv, wy)
      let r = 0
      let g = 0
      let bl = 0
      if (iu >= 1 && iv >= 1 && iu < W - 2 && iv < H - 2) {
        let i = ((iv - 1) * W + iu - 1) * 4
        for (let k = 0; k < 4; k++, i += W * 4) {
          const wk = wy[k]
          r += wk * (wx[0] * s[i] + wx[1] * s[i + 4] + wx[2] * s[i + 8] + wx[3] * s[i + 12])
          g += wk * (wx[0] * s[i + 1] + wx[1] * s[i + 5] + wx[2] * s[i + 9] + wx[3] * s[i + 13])
          bl += wk * (wx[0] * s[i + 2] + wx[1] * s[i + 6] + wx[2] * s[i + 10] + wx[3] * s[i + 14])
        }
      } else {
        for (let k = 0; k < 4; k++) {
          const yy = Math.min(H - 1, Math.max(0, iv - 1 + k))
          for (let m = 0; m < 4; m++) {
            const xx = Math.min(W - 1, Math.max(0, iu - 1 + m))
            const i = (yy * W + xx) * 4
            const wk = wy[k] * wx[m]
            r += wk * s[i]
            g += wk * s[i + 1]
            bl += wk * s[i + 2]
          }
        }
      }
      out[o] = r < 0 ? 0 : r > 65535 ? 65535 : r + 0.5
      out[o + 1] = g < 0 ? 0 : g > 65535 ? 65535 : g + 0.5
      out[o + 2] = bl < 0 ? 0 : bl > 65535 ? 65535 : bl + 0.5
      out[o + 3] = 65535
    }
    if (onProgress && (y & 127) === 127) onProgress((y + 1) / H)
  }
}
