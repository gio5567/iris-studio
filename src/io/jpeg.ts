// JPEG schrijven via de browser (canvas), met de dpi in de JFIF-kop.

import type { Raster } from '../core/types'
import { IoError, throwIfAborted, yieldToUi } from './errors'
import { TO8 } from './raster'

/**
 * Zet de dpi in de JFIF-kop van een JPEG. Bestaat de kop nog niet, dan wordt
 * hij toegevoegd. Geeft het (mogelijk nieuwe) bestand terug.
 */
export function setJpegDpi(bytes: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Geen JPEG')
  const d = Math.max(1, Math.min(65535, Math.round(dpi)))
  const isJfif = bytes.length >= 18 && bytes[2] === 0xff && bytes[3] === 0xe0 && bytes[6] === 0x4a && bytes[7] === 0x46 && bytes[8] === 0x49 && bytes[9] === 0x46 && bytes[10] === 0
  if (isJfif) {
    const out = new Uint8Array(bytes)
    out[13] = 1 // eenheid: punten per inch
    out[14] = d >> 8
    out[15] = d & 255
    out[16] = d >> 8
    out[17] = d & 255
    return out
  }
  const app0 = new Uint8Array([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, d >> 8, d & 255, d >> 8, d & 255, 0, 0])
  const out = new Uint8Array(bytes.length + app0.length)
  out.set(bytes.subarray(0, 2), 0)
  out.set(app0, 2)
  out.set(bytes.subarray(2), 2 + app0.length)
  return out
}

/** Lees de dpi uit de JFIF-kop (voor controle); undefined als die er niet in staat. */
export function readJpegDpi(bytes: Uint8Array): number | undefined {
  if (bytes.length < 18 || bytes[2] !== 0xff || bytes[3] !== 0xe0 || bytes[6] !== 0x4a || bytes[7] !== 0x46) return undefined
  const x = (bytes[14] << 8) | bytes[15]
  return bytes[13] === 1 ? x : bytes[13] === 2 ? x * 2.54 : undefined
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    return c
  }
  throw new IoError('JPEG opslaan lukt niet in deze browser. Kies PNG of TIFF.')
}

/** Codeer een Raster als JPEG. Doorzichtige delen worden zwart. */
export async function encodeRasterJpeg(raster: Raster, quality: number, dpi: number, opts?: { signal?: AbortSignal; onProgress?: (f: number) => void }): Promise<Blob> {
  const { width, height, data } = raster
  const canvas = makeCanvas(width, height)
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) throw new IoError('De afbeelding is te groot om als JPEG op te slaan. Kies PNG of TIFF, of een kleiner formaat.')
  const rowsPerBand = Math.max(1, Math.floor((1 << 20) / width))
  for (let y0 = 0; y0 < height; y0 += rowsPerBand) {
    throwIfAborted(opts?.signal)
    const rows = Math.min(rowsPerBand, height - y0)
    const img = ctx.createImageData(width, rows)
    const out = img.data
    const base = y0 * width * 4
    for (let i = 0, n = width * rows * 4; i < n; i += 4) {
      const a = data[base + i + 3]
      if (a === 65535) {
        out[i] = TO8[data[base + i]]
        out[i + 1] = TO8[data[base + i + 1]]
        out[i + 2] = TO8[data[base + i + 2]]
      } else {
        const f = a / 65535
        out[i] = TO8[Math.round(data[base + i] * f)]
        out[i + 1] = TO8[Math.round(data[base + i + 1] * f)]
        out[i + 2] = TO8[Math.round(data[base + i + 2] * f)]
      }
      out[i + 3] = 255
    }
    ctx.putImageData(img, 0, y0)
    opts?.onProgress?.(((y0 + rows) / height) * 0.6)
    await yieldToUi()
  }
  const q = Math.max(0.01, Math.min(1, quality / 100))
  let blob: Blob | null
  if ('convertToBlob' in canvas) blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q })
  else blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', q))
  throwIfAborted(opts?.signal)
  if (!blob || blob.type !== 'image/jpeg') throw new IoError('De afbeelding is te groot om als JPEG op te slaan. Kies PNG of TIFF, of een kleiner formaat.')
  const bytes = setJpegDpi(new Uint8Array(await blob.arrayBuffer()), dpi)
  opts?.onProgress?.(1)
  return new Blob([bytes], { type: 'image/jpeg' })
}
