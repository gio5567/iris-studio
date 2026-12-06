// Robuuste cirkel- en ellipsfit op randpunten.

export interface Circle {
  x: number
  y: number
  r: number
}

export interface EllipseFit {
  x: number
  y: number
  a: number
  b: number
  phi: number
}

export interface EdgePoint {
  x: number
  y: number
  /** Hoek van de straal waarop het punt is gevonden (radialen). */
  angle: number
  /** Sterkte van de rand (donker naar licht, naar buiten toe). */
  strength: number
  /** Basisgewicht 0..1 (0 = doet niet mee). */
  weight: number
}

export function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((p, q) => p - q)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])
  for (let c = 0; c < n; c++) {
    let piv = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r
    if (Math.abs(M[piv][c]) < 1e-12) return null
    ;[M[c], M[piv]] = [M[piv], M[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r][c] / M[c][c]
      if (f === 0) continue
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]
    }
  }
  return M.map((row, i) => row[n] / M[i][i])
}

function tukey(u: number): number {
  const a = Math.abs(u)
  if (a >= 1) return 0
  const t = 1 - a * a
  return t * t
}

export interface RobustCircle {
  circle: Circle
  /** Eindgewicht per punt (0 = uitschieter). */
  weights: Float64Array
  /** Robuuste spreiding van de afwijkingen (pixels). */
  sigma: number
}

/**
 * Past een cirkel op de punten met herhaald herwogen kleinste kwadraten
 * (Tukey). Punten die niet bij de cirkel horen (ooglid, reflectie) vallen af.
 */
export function fitCircleRobust(pts: EdgePoint[], init: Circle, sigmaFloorRel = 0.004): RobustCircle {
  let { x, y, r } = init
  const w = new Float64Array(pts.length)
  let sigma = 1
  for (let iter = 0; iter < 12; iter++) {
    const gate = (iter < 3 ? 0.06 : 0.035) * r + 1
    const abs: number[] = []
    for (const p of pts) {
      if (p.weight <= 0) continue
      const e = Math.abs(Math.hypot(p.x - x, p.y - y) - r)
      if (e < gate) abs.push(e)
    }
    sigma = Math.max(1.4826 * median(abs), sigmaFloorRel * r + 0.3)
    const c = Math.min(3 * sigma, gate)
    const A = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]
    const g = [0, 0, 0]
    let sw = 0
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const dx = p.x - x
      const dy = p.y - y
      const d = Math.hypot(dx, dy) || 1e-9
      const e = d - r
      const wi = p.weight * tukey(e / c)
      w[i] = wi
      if (wi <= 0) continue
      const J = [-dx / d, -dy / d, -1]
      for (let a = 0; a < 3; a++) {
        g[a] += wi * J[a] * e
        for (let b = 0; b < 3; b++) A[a][b] += wi * J[a] * J[b]
      }
      sw += wi
    }
    if (sw < 3) break
    for (let a = 0; a < 3; a++) A[a][a] += 1e-9 * sw
    const delta = solve(A, g.map((v) => -v))
    if (!delta) break
    x += delta[0]
    y += delta[1]
    r += delta[2]
    if (Math.abs(delta[0]) + Math.abs(delta[1]) + Math.abs(delta[2]) < 1e-3) break
  }
  return { circle: { x, y, r }, weights: w, sigma }
}

export function ellipseResidual(p: EllipseFit, px: number, py: number): number {
  const c = Math.cos(p.phi)
  const s = Math.sin(p.phi)
  const dx = px - p.x
  const dy = py - p.y
  const lx = (dx * c + dy * s) / p.a
  const ly = (-dx * s + dy * c) / p.b
  const rho = Math.hypot(lx, ly) || 1e-9
  return Math.hypot(dx, dy) * (1 - 1 / rho)
}

/** Gewogen RMS van de afwijking van de punten tot de ellips (pixels). */
export function ellipseRms(p: EllipseFit, pts: EdgePoint[], w: ArrayLike<number>): number {
  let s = 0
  let sw = 0
  for (let i = 0; i < pts.length; i++) {
    if (w[i] <= 0) continue
    const e = ellipseResidual(p, pts[i].x, pts[i].y)
    s += w[i] * e * e
    sw += w[i]
  }
  return sw > 0 ? Math.sqrt(s / sw) : Infinity
}

/** Past een ellips (5 vrijheden) op de punten met vaste gewichten (Levenberg-Marquardt). */
export function fitEllipse(pts: EdgePoint[], w: ArrayLike<number>, init: EllipseFit): EllipseFit {
  let p: EllipseFit = { ...init }
  const toArr = (q: EllipseFit) => [q.x, q.y, q.a, q.b, q.phi]
  const fromArr = (v: number[]): EllipseFit => ({ x: v[0], y: v[1], a: v[2], b: v[3], phi: v[4] })
  const cost = (q: EllipseFit) => {
    let s = 0
    for (let i = 0; i < pts.length; i++) {
      if (w[i] <= 0) continue
      const e = ellipseResidual(q, pts[i].x, pts[i].y)
      s += w[i] * e * e
    }
    return s
  }
  let lambda = 1e-2
  let cur = cost(p)
  const steps = [0.25, 0.25, 0.25, 0.25, 1e-3]
  for (let iter = 0; iter < 40; iter++) {
    const v = toArr(p)
    const A = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0])
    const g = [0, 0, 0, 0, 0]
    const variants = steps.map((st, k) => {
      const vv = [...v]
      vv[k] += st
      return fromArr(vv)
    })
    for (let i = 0; i < pts.length; i++) {
      if (w[i] <= 0) continue
      const e = ellipseResidual(p, pts[i].x, pts[i].y)
      const J = variants.map((q, k) => (ellipseResidual(q, pts[i].x, pts[i].y) - e) / steps[k])
      for (let a = 0; a < 5; a++) {
        g[a] += w[i] * J[a] * e
        for (let b = 0; b < 5; b++) A[a][b] += w[i] * J[a] * J[b]
      }
    }
    let improved = false
    for (let tries = 0; tries < 6; tries++) {
      const M = A.map((row, a) => row.map((val, b) => (a === b ? val * (1 + lambda) + 1e-9 : val)))
      const delta = solve(M, g.map((x) => -x))
      if (!delta) {
        lambda *= 10
        continue
      }
      const cand = fromArr(v.map((x, k) => x + delta[k]))
      if (cand.a > 1 && cand.b > 1) {
        const c2 = cost(cand)
        if (c2 < cur) {
          const rel = (cur - c2) / (cur + 1e-12)
          p = cand
          cur = c2
          lambda = Math.max(lambda / 5, 1e-7)
          improved = rel > 1e-7
          break
        }
      }
      lambda *= 10
    }
    if (!improved) break
  }
  // Normaliseren: a = halve as langs phi, phi in (-90, 90] graden.
  let phi = p.phi % Math.PI
  if (phi > Math.PI / 2) phi -= Math.PI
  if (phi <= -Math.PI / 2) phi += Math.PI
  return { ...p, phi }
}
