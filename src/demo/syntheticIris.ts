// Kunstmatige macrofoto van een oog, om mee te testen zolang er geen echte
// foto's zijn. Bevat alles waar de app mee om moet kunnen gaan: irisvezels,
// pupil, reflecties van een lamp, oogleden, wimpers en sensorruis.

import type { Ellipse, Raster } from '../core/types'

export interface SyntheticEyeOptions {
  width?: number
  height?: number
  seed?: number
  color?: 'blue' | 'green' | 'brown' | 'grey'
  reflections?: boolean
  eyelids?: boolean
  /** Standaardafwijking van de ruis, 0..1 (0.01 = lage ISO, 0.04 = hoge ISO). */
  noise?: number
  /** Onscherpte buiten een ring, voor het testen van focus stacking: 0 = alles scherp. */
  focusRing?: { center: number; width: number } | null
}

export interface SyntheticEye {
  raster: Raster
  /** De werkelijke ligging, om de detectie mee te controleren. */
  truth: { iris: Ellipse; pupil: Ellipse }
}

const PALETTES = {
  blue: { outer: [0.2, 0.36, 0.56], inner: [0.62, 0.55, 0.36], fibre: [0.72, 0.84, 0.95] },
  green: { outer: [0.25, 0.4, 0.26], inner: [0.66, 0.5, 0.22], fibre: [0.72, 0.82, 0.55] },
  brown: { outer: [0.3, 0.17, 0.08], inner: [0.5, 0.28, 0.1], fibre: [0.72, 0.48, 0.24] },
  grey: { outer: [0.36, 0.42, 0.47], inner: [0.6, 0.56, 0.45], fibre: [0.82, 0.86, 0.9] },
} as const

function makeRng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
}

function hash(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Waardenruis 0..1; periodiek in x als periodX > 0. */
function vnoise(x: number, y: number, seed: number, periodX = 0): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const wrap = (v: number) => (periodX > 0 ? ((v % periodX) + periodX) % periodX : v)
  const a = hash(wrap(x0), y0, seed)
  const b = hash(wrap(x0 + 1), y0, seed)
  const c = hash(wrap(x0), y0 + 1, seed)
  const d = hash(wrap(x0 + 1), y0 + 1, seed)
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

export function makeSyntheticEye(opts: SyntheticEyeOptions = {}): SyntheticEye {
  const width = opts.width ?? 2136
  const height = opts.height ?? 1424
  const seed = opts.seed ?? 1
  const pal = PALETTES[opts.color ?? 'blue']
  const withReflections = opts.reflections ?? true
  const withEyelids = opts.eyelids ?? true
  const noise = opts.noise ?? 0.012
  const rng = makeRng(seed)

  const R = height * (0.39 + rng() * 0.03)
  const cx = width * (0.5 + (rng() - 0.5) * 0.06)
  const cy = height * (0.52 + (rng() - 0.5) * 0.04)
  const pr = R * (0.28 + rng() * 0.08)
  const pcx = cx + (rng() - 0.5) * R * 0.03
  const pcy = cy + (rng() - 0.5) * R * 0.03

  const data = new Uint16Array(width * height * 4)
  const TAU = Math.PI * 2

  // Reflecties: een rechthoekige softbox en een kleine ronde lamp.
  const refl = [
    { x: cx - R * 0.34, y: cy - R * 0.36, w: R * 0.16, h: R * 0.22, round: false },
    { x: cx + R * 0.42, y: cy + R * 0.18, w: R * 0.05, h: R * 0.05, round: true },
  ]

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx
      const dy = y - cy
      const dist = Math.hypot(dx, dy)
      const d = dist / R
      const ang = Math.atan2(dy, dx)
      const au = (ang / TAU + 0.5) * 256 // 0..256, periodiek

      // --- oogwit ---
      const veins = Math.pow(vnoise(x / (R * 0.05), y / (R * 0.012) + vnoise(x / (R * 0.2), y / (R * 0.2), seed + 9) * 6, seed + 3), 6)
      const shade = 1 - 0.35 * smooth(1.0, 2.2, d)
      let r = (0.88 - veins * 0.25) * shade
      let g = (0.84 - veins * 0.5) * shade
      let b = (0.82 - veins * 0.5) * shade

      // --- iris ---
      if (d < 1.03) {
        const pd = Math.hypot(x - pcx, y - pcy) / pr
        // Vezels: vooral afhankelijk van de hoek, licht golvend naar buiten.
        const wobble = (vnoise(au / 6, d * 3, seed + 21, 43) - 0.5) * 3
        const f1 = vnoise(au * 1.6 + wobble, d * 2.5, seed + 1, 410)
        const f2 = vnoise(au * 4.5 + wobble * 2, d * 6, seed + 2, 1152)
        const fibres = Math.pow(f1 * 0.6 + f2 * 0.4, 1.6)
        // Kraag (collarette): gekartelde lichtere ring rond de pupil.
        const collarR = 0.46 + (vnoise(au / 3, 0, seed + 5, 86) - 0.5) * 0.14
        const collar = Math.exp(-Math.pow((d - collarR) / 0.05, 2))
        const innerZone = 1 - smooth(collarR - 0.08, collarR + 0.1, d)
        // Crypten: donkere holtes.
        const crypt = smooth(0.66, 0.8, vnoise(au / 2.2, d * 7, seed + 7, 117)) * smooth(0.35, 0.5, d) * (1 - smooth(0.75, 0.95, d))
        const limbal = smooth(0.82, 1.0, d)

        let ir = pal.outer[0] + (pal.inner[0] - pal.outer[0]) * innerZone
        let ig = pal.outer[1] + (pal.inner[1] - pal.outer[1]) * innerZone
        let ib = pal.outer[2] + (pal.inner[2] - pal.outer[2]) * innerZone
        const fAmt = fibres * 0.75 + collar * 0.25
        ir += (pal.fibre[0] - ir) * fAmt
        ig += (pal.fibre[1] - ig) * fAmt
        ib += (pal.fibre[2] - ib) * fAmt
        const dark = (1 - crypt * 0.6) * (1 - limbal * 0.65) * (0.75 + 0.25 * smooth(1, 1.6, pd))
        ir *= dark
        ig *= dark
        ib *= dark

        // Pupil.
        const pupil = 1 - smooth(0.96, 1.04, pd)
        ir = ir * (1 - pupil) + 0.015 * pupil
        ig = ig * (1 - pupil) + 0.015 * pupil
        ib = ib * (1 - pupil) + 0.02 * pupil

        const edge = 1 - smooth(0.985, 1.03, d)
        r = r * (1 - edge) + ir * edge
        g = g * (1 - edge) + ig * edge
        b = b * (1 - edge) + ib * edge
      }

      // --- reflecties ---
      if (withReflections) {
        for (const s of refl) {
          let a: number
          if (s.round) {
            a = 1 - smooth(0.7, 1.1, Math.hypot(x - s.x, y - s.y) / s.w)
          } else {
            const qx = Math.abs(x - s.x) / s.w
            const qy = Math.abs(y - s.y) / s.h
            a = (1 - smooth(0.8, 1.05, qx)) * (1 - smooth(0.8, 1.05, qy))
          }
          if (a > 0) {
            r += (0.98 - r) * a
            g += (0.98 - g) * a
            b += (1.0 - b) * a
          }
        }
      }

      // --- oogleden ---
      if (withEyelids) {
        const nx = dx / R
        const upperY = cy - R * (0.78 - 0.16 * nx * nx)
        const lowerY = cy + R * (1.0 - 0.1 * nx * nx)
        const lidU = 1 - smooth(-R * 0.02, R * 0.02, y - upperY)
        const lidL = smooth(-R * 0.02, R * 0.02, y - lowerY)
        const lid = Math.max(lidU, lidL)
        if (lid > 0) {
          const tex = vnoise(x / (R * 0.03), y / (R * 0.03), seed + 11) * 0.06
          const sr = 0.78 + tex
          const sg = 0.56 + tex
          const sb = 0.47 + tex
          r = r * (1 - lid) + sr * lid
          g = g * (1 - lid) + sg * lid
          b = b * (1 - lid) + sb * lid
        } else {
          // Schaduw van het bovenooglid op het oog.
          const sh = 1 - 0.4 * (1 - smooth(0, R * 0.18, y - upperY))
          r *= sh
          g *= sh
          b *= sh
        }
      }

      const i = (y * width + x) * 4
      data[i] = r * 65535
      data[i + 1] = g * 65535
      data[i + 2] = b * 65535
      data[i + 3] = 65535
    }
  }

  // --- wimpers: donkere gebogen lijnen vanaf het bovenooglid ---
  if (withEyelids) {
    const count = 46
    for (let k = 0; k < count; k++) {
      const nx = -0.95 + (1.9 * (k + rng() * 0.6)) / count
      let lx = cx + nx * R
      let ly = cy - R * (0.78 - 0.16 * nx * nx)
      const len = R * (0.12 + rng() * 0.16)
      let dirX = nx * 0.35 + (rng() - 0.5) * 0.3
      let dirY = 1
      const thick = R * (0.006 + rng() * 0.005)
      const steps = Math.ceil(len)
      for (let s = 0; s < steps; s++) {
        const t = s / steps
        const w = thick * (1 - t * 0.8)
        const x0 = Math.max(0, Math.floor(lx - w - 1))
        const x1 = Math.min(width - 1, Math.ceil(lx + w + 1))
        const y0 = Math.max(0, Math.floor(ly - w - 1))
        const y1 = Math.min(height - 1, Math.ceil(ly + w + 1))
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const a = (1 - smooth(w * 0.6, w * 1.2, Math.hypot(xx - lx, yy - ly))) * 0.5
            if (a <= 0) continue
            const i = (yy * width + xx) * 4
            data[i] *= 1 - a
            data[i + 1] *= 1 - a
            data[i + 2] *= 1 - a
          }
        }
        const n = Math.hypot(dirX, dirY)
        lx += dirX / n
        ly += dirY / n
        dirX += nx * 0.004
        dirY -= 0.002
      }
    }
  }

  // --- onscherpte buiten de scherpe ring (voor focus stacking) ---
  if (opts.focusRing) {
    blurOutsideRing(data, width, height, cx, cy, R, opts.focusRing)
  }

  // --- sensorruis ---
  if (noise > 0) {
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const n = (rng() + rng() + rng() - 1.5) * noise * 1.63 * 65535
        const v = data[i + c] + n
        data[i + c] = v < 0 ? 0 : v > 65535 ? 65535 : v
      }
    }
  }

  return {
    raster: { width, height, data },
    truth: {
      iris: { cx, cy, rx: R, ry: R, rotation: 0 },
      pupil: { cx: pcx, cy: pcy, rx: pr, ry: pr, rotation: 0 },
    },
  }
}

/** Vervaag alles behalve een ring rond de pupil; hoe verder van de ring, hoe onscherper. */
function blurOutsideRing(data: Uint16Array, width: number, height: number, cx: number, cy: number, R: number, ring: { center: number; width: number }) {
  const src = data.slice()
  const maxRadius = Math.max(2, Math.round(R * 0.012))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x - cx, y - cy) / R
      const off = Math.max(0, Math.abs(d - ring.center) - ring.width / 2)
      const rad = Math.min(maxRadius, Math.round(off * maxRadius * 4))
      if (rad < 1) continue
      let sr = 0
      let sg = 0
      let sb = 0
      let n = 0
      const stepPx = Math.max(1, Math.floor(rad / 3))
      for (let yy = -rad; yy <= rad; yy += stepPx) {
        const py = Math.min(height - 1, Math.max(0, y + yy))
        for (let xx = -rad; xx <= rad; xx += stepPx) {
          const px = Math.min(width - 1, Math.max(0, x + xx))
          const j = (py * width + px) * 4
          sr += src[j]
          sg += src[j + 1]
          sb += src[j + 2]
          n++
        }
      }
      const i = (y * width + x) * 4
      data[i] = sr / n
      data[i + 1] = sg / n
      data[i + 2] = sb / n
    }
  }
}

const DEMO_COLORS = ['blue', 'green', 'brown', 'grey'] as const

/** Een voorbeeldoog voor in de app; elke aanroep met een ander nummer geeft een ander oog. */
export function makeDemoEye(index: number): SyntheticEye {
  return makeSyntheticEye({ seed: index + 1, color: DEMO_COLORS[index % DEMO_COLORS.length], noise: 0.012 })
}
