// Het deel van het coderen dat zowel in het venster als in de worker draait.

import type { Raster } from '../core/types'
import { encodeRasterPng } from './png'
import { encodeRasterTiff } from './tiff'

export interface LosslessJob {
  format: 'png' | 'tiff'
  sixteenBit: boolean
  dpi: number
}

/** PNG of TIFF coderen. Geeft de stukken van het bestand terug. */
export function encodeLossless(raster: Raster, job: LosslessJob, onProgress?: (f: number) => void): Uint8Array<ArrayBuffer>[] {
  if (job.format === 'png') return encodeRasterPng(raster, { sixteenBit: job.sixteenBit, dpi: job.dpi, onProgress })
  const parts = encodeRasterTiff(raster, { sixteenBit: job.sixteenBit, dpi: job.dpi })
  onProgress?.(1)
  return parts
}

export type WorkerRequest = { width: number; height: number; buffer: ArrayBuffer; job: LosslessJob }
export type WorkerReply =
  | { type: 'ready' }
  | { type: 'progress'; fraction: number }
  | { type: 'done'; parts: ArrayBuffer[]; buffer: ArrayBuffer }
  | { type: 'error'; message: string; buffer: ArrayBuffer }
