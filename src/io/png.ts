// PNG schrijven (8 of 16 bit, met dpi en sRGB-aanduiding) en lezen.
// Schrijven doen we zelf, in banden via fflate, zodat ook heel grote
// afbeeldingen (60 x 90 cm op 300 dpi) lukken zonder alles drie keer in het
// geheugen te hebben. Lezen gaat via fast-png.

import { decode as fastPngDecode } from 'fast-png'
import { Zlib } from 'fflate'
import type { Mask, Raster } from '../core/types'
import { TO8, isOpaque } from './raster'

const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length))
  return out
}

function u32s(...values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4)
  const dv = new DataView(out.buffer)
  values.forEach((v, i) => dv.setUint32(i * 4, v))
  return out
}

export interface PngSource {
  width: number
  height: number
  channels: 1 | 3 | 4
  depth: 8 | 16
  /** Schrijf rij y naar out vanaf offset; 16-bit waarden met de hoogste byte eerst. */
  writeRow: (y: number, out: Uint8Array, offset: number) => void
  /** Wordt in het bestand gezet (pHYs) als hij is opgegeven. */
  dpi?: number
  /** Markeer het bestand als sRGB. */
  srgb?: boolean
  /** Compressie 0..9 (standaard 4: vlot en toch flink kleiner). */
  level?: number
  onProgress?: (fraction: number) => void
}

/** Schrijf een PNG. Geeft de stukken van het bestand terug, klaar voor `new Blob(parts)`. */
export function writePng(src: PngSource): Uint8Array<ArrayBuffer>[] {
  const { width, height, channels, depth } = src
  if (!(width > 0 && height > 0)) throw new Error('Lege afbeelding')
  const parts: Uint8Array<ArrayBuffer>[] = []
  const push = (u: Uint8Array) => parts.push(u as Uint8Array<ArrayBuffer>)
  push(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))

  const ihdr = new Uint8Array(13)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, width)
  dv.setUint32(4, height)
  ihdr[8] = depth
  ihdr[9] = channels === 1 ? 0 : channels === 3 ? 2 : 6
  push(chunk('IHDR', ihdr))
  if (src.srgb) {
    push(chunk('sRGB', new Uint8Array([0])))
    // Voor programma's die sRGB niet kennen: dezelfde informatie als gamma en kleurpunten.
    push(chunk('gAMA', u32s(45455)))
    push(chunk('cHRM', u32s(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000)))
  }
  if (src.dpi && src.dpi > 0) {
    const ppm = Math.round(src.dpi / 0.0254)
    const phys = new Uint8Array(9)
    phys.set(u32s(ppm, ppm))
    phys[8] = 1
    push(chunk('pHYs', phys))
  }

  const bpp = (channels * depth) / 8
  const rowLen = width * bpp
  const stride = rowLen + 1
  const rowsPerBand = Math.max(1, Math.min(height, Math.floor((1 << 20) / stride)))
  const zlib = new Zlib({ level: (src.level ?? 4) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 })
  zlib.ondata = (data) => {
    if (data.length) push(chunk('IDAT', data))
  }
  for (let y0 = 0; y0 < height; y0 += rowsPerBand) {
    const rows = Math.min(rowsPerBand, height - y0)
    const band = new Uint8Array(rows * stride)
    for (let r = 0; r < rows; r++) {
      const o = r * stride
      band[o] = 1 // filter "Sub": elk byte min het overeenkomstige byte van de pixel links ervan
      src.writeRow(y0 + r, band, o + 1)
      for (let i = o + rowLen; i > o + bpp; i--) band[i] = (band[i] - band[i - bpp]) & 255
    }
    zlib.push(band, y0 + rows >= height)
    src.onProgress?.((y0 + rows) / height)
  }
  push(chunk('IEND', new Uint8Array(0)))
  return parts
}

export function concatParts(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let n = 0
  for (const p of parts) n += p.length
  const out = new Uint8Array(n)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export interface RasterPngOptions {
  sixteenBit: boolean
  dpi?: number
  /** 'auto' = alleen een alpha-kanaal als er doorzichtigheid in zit. */
  alpha?: 'auto' | 'always' | 'never'
  level?: number
  onProgress?: (fraction: number) => void
}

/** Codeer een Raster als PNG (sRGB). */
export function encodeRasterPng(raster: Raster, opts: RasterPngOptions): Uint8Array<ArrayBuffer>[] {
  const { width, data } = raster
  const mode = opts.alpha ?? 'auto'
  const withAlpha = mode === 'always' || (mode === 'auto' && !isOpaque(raster))
  const channels = withAlpha ? 4 : 3
  const writeRow = opts.sixteenBit
    ? (y: number, out: Uint8Array, o: number) => {
        let s = y * width * 4
        for (let x = 0; x < width; x++, s += 4) {
          for (let c = 0; c < channels; c++) {
            const v = data[s + c]
            out[o++] = v >> 8
            out[o++] = v & 255
          }
        }
      }
    : (y: number, out: Uint8Array, o: number) => {
        let s = y * width * 4
        for (let x = 0; x < width; x++, s += 4) {
          for (let c = 0; c < channels; c++) out[o++] = TO8[data[s + c]]
        }
      }
  return writePng({ width, height: raster.height, channels, depth: opts.sixteenBit ? 16 : 8, writeRow, dpi: opts.dpi, srgb: true, level: opts.level, onProgress: opts.onProgress })
}

/** Codeer een masker als grijze 8-bit PNG. */
export function encodeMaskPng(mask: Mask): Uint8Array<ArrayBuffer> {
  const { width, data } = mask
  return concatParts(
    writePng({
      width,
      height: mask.height,
      channels: 1,
      depth: 8,
      level: 6,
      writeRow: (y, out, o) => out.set(data.subarray(y * width, (y + 1) * width), o),
    }),
  )
}

export interface DecodedPngRaster {
  raster: Raster
  bitDepth: 8 | 16
  /** Dpi uit het bestand, als die erin staat. */
  dpi?: number
}

/** Lees een PNG (grijs of kleur, 8 of 16 bit, met of zonder alpha) in als Raster. */
export function decodePngBytes(bytes: Uint8Array | ArrayBuffer): DecodedPngRaster {
  const png = fastPngDecode(bytes)
  const { width, height, channels, depth } = png
  if (png.palette || (depth !== 8 && depth !== 16)) throw new Error('PNG met kleurentabel of minder dan 8 bit')
  const src = png.data
  const out = new Uint16Array(width * height * 4)
  const scale = depth === 8 ? 257 : 1
  const n = width * height
  for (let i = 0; i < n; i++) {
    const s = i * channels
    const d = i * 4
    if (channels >= 3) {
      out[d] = src[s] * scale
      out[d + 1] = src[s + 1] * scale
      out[d + 2] = src[s + 2] * scale
      out[d + 3] = channels === 4 ? src[s + 3] * scale : 65535
    } else {
      const g = src[s] * scale
      out[d] = out[d + 1] = out[d + 2] = g
      out[d + 3] = channels === 2 ? src[s + 1] * scale : 65535
    }
  }
  const dpi = png.resolution && png.resolution.unit === 1 ? png.resolution.x * 0.0254 : undefined
  return { raster: { width, height, data: out }, bitDepth: depth === 16 ? 16 : 8, dpi }
}

/** Lees een grijze 8-bit PNG in als masker. */
export function decodeMaskPng(bytes: Uint8Array): Mask {
  const png = fastPngDecode(bytes)
  if (png.channels !== 1 || png.depth !== 8) throw new Error('Onverwacht maskerformaat')
  return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length).slice() }
}

/** Kleurdiepte uit de kop van een PNG-bestand (0 als het geen PNG is). */
export function pngBitDepth(head: Uint8Array): number {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10]
  if (head.length < 26) return 0
  for (let i = 0; i < 8; i++) if (head[i] !== sig[i]) return 0
  return head[24]
}
