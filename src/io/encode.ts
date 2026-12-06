// Een Raster coderen als PNG, JPEG of TIFF, met de dpi in het bestand.

import type { ExportSettings, Raster } from '../core/types'
import { abortError, throwIfAborted } from './errors'
import { encodeRasterJpeg } from './jpeg'
import { encodeLossless, type LosslessJob, type WorkerReply, type WorkerRequest } from './encodeCore'

export interface EncodeOptions {
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
  /**
   * PNG en TIFF in een aparte Web Worker coderen, zodat het venster blijft
   * reageren. De pixels worden daarvoor tijdelijk uitgeleend: tijdens het
   * coderen is `raster.data` leeg, daarna staat hij weer terug. Wordt er
   * tussentijds afgebroken, dan is het Raster niet meer bruikbaar.
   */
  inWorker?: boolean
}

export const MIME: Record<ExportSettings['format'], string> = { png: 'image/png', jpeg: 'image/jpeg', tiff: 'image/tiff' }
export const EXTENSION: Record<ExportSettings['format'], string> = { png: '.png', jpeg: '.jpg', tiff: '.tif' }

function startWorker(): Promise<Worker | null> {
  return new Promise((resolve) => {
    if (typeof Worker === 'undefined') return resolve(null)
    let worker: Worker
    try {
      worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      return resolve(null)
    }
    const give = (w: Worker | null) => {
      clearTimeout(timer)
      worker.onmessage = null
      worker.onerror = null
      if (!w) worker.terminate()
      resolve(w)
    }
    const timer = setTimeout(() => give(null), 8000)
    worker.onmessage = (ev: MessageEvent<WorkerReply>) => give(ev.data?.type === 'ready' ? worker : null)
    worker.onerror = (ev) => {
      ev.preventDefault?.()
      give(null)
    }
  })
}

async function encodeInWorker(raster: Raster, job: LosslessJob, opts: EncodeOptions): Promise<Uint8Array<ArrayBuffer>[] | null> {
  // De worker meldt zich eerst; pas daarna lenen we de pixels uit. Start hij
  // niet, dan coderen we gewoon in het venster.
  const worker = await startWorker()
  if (!worker) return null
  throwIfAborted(opts.signal)
  const whole = raster.data.byteOffset === 0 && raster.data.byteLength === raster.data.buffer.byteLength && raster.data.buffer instanceof ArrayBuffer
  if (!whole) {
    worker.terminate()
    return null
  }
  return new Promise((resolve, reject) => {
    const buffer = raster.data.buffer as ArrayBuffer
    const restore = (b: ArrayBuffer) => {
      raster.data = new Uint16Array(b)
    }
    const finish = () => {
      opts.signal?.removeEventListener('abort', onAbort)
      worker.terminate()
    }
    const onAbort = () => {
      finish()
      reject(abortError())
    }
    opts.signal?.addEventListener('abort', onAbort)
    worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
      const msg = ev.data
      if (msg.type === 'progress') opts.onProgress?.(msg.fraction)
      else if (msg.type === 'done') {
        restore(msg.buffer)
        finish()
        resolve(msg.parts.map((p) => new Uint8Array(p)))
      } else if (msg.type === 'error') {
        restore(msg.buffer)
        finish()
        reject(new Error(msg.message))
      }
    }
    worker.onerror = (ev) => {
      ev.preventDefault?.()
      finish()
      reject(new Error(`Coderen mislukt: ${ev.message || 'onbekende fout'}`))
    }
    const req: WorkerRequest = { width: raster.width, height: raster.height, buffer, job }
    worker.postMessage(req, [buffer])
  })
}

/** Codeer een Raster als PNG, JPEG of TIFF, met de dpi in het bestand. sRGB. */
export async function encodeRaster(raster: Raster, settings: ExportSettings, opts: EncodeOptions = {}): Promise<Blob> {
  throwIfAborted(opts.signal)
  const dpi = settings.dpi > 0 ? settings.dpi : 300
  if (settings.format === 'jpeg') return encodeRasterJpeg(raster, settings.quality, dpi, opts)

  const job: LosslessJob = { format: settings.format, sixteenBit: settings.sixteenBit, dpi }
  let parts: Uint8Array<ArrayBuffer>[] | null = null
  if (opts.inWorker) parts = await encodeInWorker(raster, job, opts)
  if (!parts) parts = encodeLossless(raster, job, opts.onProgress)
  throwIfAborted(opts.signal)
  return new Blob(parts, { type: MIME[settings.format] })
}
