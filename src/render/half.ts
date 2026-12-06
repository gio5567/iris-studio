// Omzetten van 16-bit sRGB-pixels naar lineaire half-floats voor de GPU.
// Een half-float heeft 11 bits precisie per stop: in de schaduwen veel fijner
// dan 16-bit gehele getallen, in de lichtste stop ongeveer 12 bits (sRGB).

import { srgbToLinear } from '../core/geometry'

const f32 = new Float32Array(1)
const u32 = new Uint32Array(f32.buffer)

/** IEEE 754 float -> half (16 bits), met afronding. */
export function toHalf(v: number): number {
  f32[0] = v
  const x = u32[0]
  const sign = (x >>> 16) & 0x8000
  const exp = (x >>> 23) & 0xff
  const mant = x & 0x7fffff
  if (exp === 255) return sign | 0x7c00 | (mant ? 0x200 : 0)
  const e = exp - 127 + 15
  if (e >= 31) return sign | 0x7c00
  if (e <= 0) {
    if (e < -10) return sign
    const m = (mant | 0x800000) >> (1 - e)
    return sign | ((m + 0x1000) >> 13)
  }
  return (sign | (e << 10)) + ((mant + 0x1000) >> 13)
}

export function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const m = h & 0x3ff
  if (e === 0) return s * m * 2 ** -24
  if (e === 31) return m ? NaN : s * Infinity
  return s * (1 + m / 1024) * 2 ** (e - 15)
}

let lutSrgb: Uint16Array | null = null
let lutLinear: Uint16Array | null = null

/** Tabel: 16-bit sRGB-waarde -> half-float lineair licht. */
export function srgbHalfLut(): Uint16Array {
  if (!lutSrgb) {
    lutSrgb = new Uint16Array(65536)
    for (let i = 0; i < 65536; i++) lutSrgb[i] = toHalf(srgbToLinear(i / 65535))
  }
  return lutSrgb
}

/** Tabel: 16-bit waarde -> half-float 0..1 (voor alpha). */
export function linearHalfLut(): Uint16Array {
  if (!lutLinear) {
    lutLinear = new Uint16Array(65536)
    for (let i = 0; i < 65536; i++) lutLinear[i] = toHalf(i / 65535)
  }
  return lutLinear
}

/** Zet `count` RGBA-pixels vanaf pixel `start` om naar lineaire half-floats in `out`. */
export function convertPixels(src: Uint16Array, start: number, count: number, out: Uint16Array): void {
  const rgb = srgbHalfLut()
  const lin = linearHalfLut()
  let s = start * 4
  const n = count * 4
  for (let o = 0; o < n; o += 4, s += 4) {
    out[o] = rgb[src[s]]
    out[o + 1] = rgb[src[s + 1]]
    out[o + 2] = rgb[src[s + 2]]
    out[o + 3] = lin[src[s + 3]]
  }
}
