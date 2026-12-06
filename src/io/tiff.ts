// TIFF schrijven (ongecomprimeerd, 8 of 16 bit, met dpi) en lezen (via utif2).

import * as UtifNs from 'utif2'
import type { Raster } from '../core/types'
import { HOST_LITTLE_ENDIAN, TO8, isOpaque, rasterFromRgba8 } from './raster'

// utif2 is een CommonJS-module; afhankelijk van de bundelaar zit hij onder `default`.
const UTIF: typeof UtifNs = (UtifNs as unknown as { default?: typeof UtifNs }).default ?? UtifNs

export interface RasterTiffOptions {
  sixteenBit: boolean
  dpi: number
  alpha?: 'auto' | 'always' | 'never'
}

interface Entry {
  tag: number
  /** 2 = tekst, 3 = SHORT, 4 = LONG, 5 = RATIONAL */
  type: 2 | 3 | 4 | 5
  values: number[] | string
}

/** Codeer een Raster als TIFF (RGB of RGBA, sRGB, zonder compressie). */
export function encodeRasterTiff(raster: Raster, opts: RasterTiffOptions): Uint8Array<ArrayBuffer>[] {
  const { width, height, data } = raster
  if (!(width > 0 && height > 0)) throw new Error('Lege afbeelding')
  const mode = opts.alpha ?? 'auto'
  const withAlpha = mode === 'always' || (mode === 'auto' && !isOpaque(raster))
  const channels = withAlpha ? 4 : 3
  const bytesPerSample = opts.sixteenBit ? 2 : 1
  const pixelBytes = width * height * channels * bytesPerSample
  if (pixelBytes > 0xfff00000) throw new Error('Te groot voor een TIFF-bestand')

  // Pixels: little-endian, rij voor rij.
  const pixels = new Uint8Array(pixelBytes + (pixelBytes & 1))
  const n = width * height
  if (opts.sixteenBit) {
    if (HOST_LITTLE_ENDIAN && (pixels.byteOffset & 1) === 0) {
      const out16 = new Uint16Array(pixels.buffer, 0, n * channels)
      if (channels === 4) out16.set(data.subarray(0, n * 4))
      else for (let i = 0, s = 0, d = 0; i < n; i++, s += 4, d += 3) {
        out16[d] = data[s]
        out16[d + 1] = data[s + 1]
        out16[d + 2] = data[s + 2]
      }
    } else {
      for (let i = 0, d = 0; i < n; i++) {
        for (let c = 0; c < channels; c++) {
          const v = data[i * 4 + c]
          pixels[d++] = v & 255
          pixels[d++] = v >> 8
        }
      }
    }
  } else {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 4) {
      for (let c = 0; c < channels; c++) pixels[d++] = TO8[data[s + c]]
    }
  }

  const dpiNum = Math.round(opts.dpi * 1000)
  const entries: Entry[] = [
    { tag: 256, type: 4, values: [width] },
    { tag: 257, type: 4, values: [height] },
    { tag: 258, type: 3, values: new Array(channels).fill(bytesPerSample * 8) },
    { tag: 259, type: 3, values: [1] }, // geen compressie
    { tag: 262, type: 3, values: [2] }, // RGB
    { tag: 273, type: 4, values: [8] }, // de pixels beginnen direct na de kop
    { tag: 274, type: 3, values: [1] },
    { tag: 277, type: 3, values: [channels] },
    { tag: 278, type: 4, values: [height] },
    { tag: 279, type: 4, values: [pixelBytes] },
    { tag: 282, type: 5, values: [dpiNum, 1000] },
    { tag: 283, type: 5, values: [dpiNum, 1000] },
    { tag: 284, type: 3, values: [1] },
    { tag: 296, type: 3, values: [2] }, // eenheid: inch
    { tag: 305, type: 2, values: 'Iris Studio\0' },
  ]
  if (withAlpha) entries.push({ tag: 338, type: 3, values: [2] }) // losse (niet voorvermenigvuldigde) alpha
  entries.sort((a, b) => a.tag - b.tag)

  const sizeOf = (e: Entry) => (e.type === 2 ? 1 : e.type === 3 ? 2 : e.type === 4 ? 4 : 8) * (e.type === 5 ? e.values.length / 2 : e.values.length)
  const ifdOffset = 8 + pixels.length
  const ifdSize = 2 + entries.length * 12 + 4
  let extraSize = 0
  for (const e of entries) {
    const s = sizeOf(e)
    if (s > 4) extraSize += s + (s & 1)
  }
  const ifd = new Uint8Array(ifdSize + extraSize)
  const dv = new DataView(ifd.buffer)
  dv.setUint16(0, entries.length, true)
  let extra = ifdSize
  entries.forEach((e, i) => {
    const o = 2 + i * 12
    const size = sizeOf(e)
    const count = e.type === 5 ? e.values.length / 2 : e.values.length
    dv.setUint16(o, e.tag, true)
    dv.setUint16(o + 2, e.type, true)
    dv.setUint32(o + 4, count, true)
    let at = o + 8
    if (size > 4) {
      at = extra
      dv.setUint32(o + 8, ifdOffset + extra, true)
      extra += size + (size & 1)
    }
    if (typeof e.values === 'string') {
      for (let k = 0; k < e.values.length; k++) ifd[at + k] = e.values.charCodeAt(k)
    } else if (e.type === 3) {
      e.values.forEach((v, k) => dv.setUint16(at + k * 2, v, true))
    } else {
      e.values.forEach((v, k) => dv.setUint32(at + k * 4, v, true))
    }
  })

  const header = new Uint8Array(8)
  header[0] = header[1] = 0x49 // "II": little-endian
  header[2] = 42
  new DataView(header.buffer).setUint32(4, ifdOffset, true)
  return [header, pixels, ifd]
}

export interface DecodedTiffRaster {
  raster: Raster
  bitDepth: 8 | 16
  dpi?: number
}

type Ifd = UtifNs.IFD & { subIFD?: Ifd[] }

function num(ifd: Ifd, tag: string, fallback: number): number {
  const v = (ifd[tag] as unknown as (number | number[])[] | undefined)?.[0]
  if (typeof v === 'number') return v
  // Breuken (zoals de resolutie) geeft utif2 als [teller, noemer].
  if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number' && v[1] !== 0) return v[0] / v[1]
  return fallback
}

/** Lees een TIFF-bestand (8 of 16 bit) in als Raster. */
export function decodeTiffBytes(buffer: ArrayBuffer): DecodedTiffRaster {
  const top = UTIF.decode(buffer) as Ifd[]
  // Een TIFF kan meerdere beelden bevatten (bijvoorbeeld een verkleinde voorvertoning): neem het grootste.
  const all: Ifd[] = []
  for (const ifd of top) {
    all.push(ifd)
    if (Array.isArray(ifd.subIFD)) all.push(...ifd.subIFD)
  }
  let best: Ifd | undefined
  let bestArea = 0
  for (const ifd of all) {
    const area = num(ifd, 't256', 0) * num(ifd, 't257', 0)
    const photometric = num(ifd, 't262', 2)
    if (area > bestArea && photometric !== 32803 && photometric !== 34892) {
      best = ifd
      bestArea = area
    }
  }
  if (!best) throw new Error('Geen afbeelding in het TIFF-bestand')
  ;(UTIF.decodeImage as (b: ArrayBuffer, ifd: Ifd, ifds?: Ifd[]) => void)(buffer, best, top)
  const width = best.width
  const height = best.height
  const src = best.data
  if (!(width > 0 && height > 0) || !src) throw new Error('Het TIFF-bestand kon niet worden uitgepakt')

  const bps = num(best, 't258', 1)
  const spp = num(best, 't277', 1)
  const photometric = num(best, 't262', 2)
  const sampleFormat = num(best, 't339', 1)
  const hasAlpha = spp >= 4 && best['t338'] !== undefined && num(best, 't338', 0) !== 0
  const resUnit = num(best, 't296', 2)
  const xres = num(best, 't282', 0)
  const dpi = xres > 0 ? (resUnit === 3 ? xres * 2.54 : resUnit === 2 ? xres : undefined) : undefined

  const n = width * height
  let raster: Raster
  if (bps === 16 && sampleFormat === 1 && (photometric === 2 || photometric === 1 || photometric === 0) && src.length >= n * spp * 2) {
    // utif2 levert 16-bit waarden altijd met de laagste byte eerst.
    const out = new Uint16Array(n * 4)
    const rgb = photometric === 2 && spp >= 3
    for (let i = 0; i < n; i++) {
      const s = i * spp * 2
      const d = i * 4
      if (rgb) {
        out[d] = src[s] | (src[s + 1] << 8)
        out[d + 1] = src[s + 2] | (src[s + 3] << 8)
        out[d + 2] = src[s + 4] | (src[s + 5] << 8)
        out[d + 3] = hasAlpha ? src[s + 6] | (src[s + 7] << 8) : 65535
      } else {
        let g = src[s] | (src[s + 1] << 8)
        if (photometric === 0) g = 65535 - g
        out[d] = out[d + 1] = out[d + 2] = g
        out[d + 3] = 65535
      }
    }
    raster = { width, height, data: out }
  } else {
    const rgba = UTIF.toRGBA8(best)
    raster = rasterFromRgba8(rgba, width, height)
    if (!hasAlpha) for (let i = 3; i < raster.data.length; i += 4) raster.data[i] = 65535
  }
  return { raster, bitDepth: bps === 16 ? 16 : 8, dpi }
}
