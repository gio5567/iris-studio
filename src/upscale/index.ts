// Opschalen voor grote afdrukken. De rekenkern staat in core.ts (gewone
// functies, los te testen); hier wordt het werk in tegels over Web Workers
// verdeeld, met voortgang en afbreken.
//
// Geheugen: de uitvoer zelf (8000 x 8000 RGBA 16-bit = 512 MB) is de enige
// grote buffer. Er worden nooit volledige kopieen in drijvende-kommagetallen
// gemaakt: elke tegel (768 px plus overlap) wordt apart uitgerekend met een
// paar MB werkgeheugen en daarna op zijn plek gezet.
import type { Raster } from '../core/types'
import {
  allocOutput,
  blitTile,
  checkUpscaleSize,
  estimateNoiseSigma,
  extractPatch,
  planTiles,
  resolveParams,
  upscaleTile,
  type TileBackend,
  type TileJob,
  type TilePlan,
  type UpscaleParams,
} from './core'

export { DEFAULT_UPSCALE_PARAMS, upscaleRasterSync, upscaleTile, estimateNoiseSigma } from './core'
export type { TileBackend, TileJob, UpscaleParams } from './core'

export interface UpscaleOptions {
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
  /** Fijnregeling van de methode (standaard niet nodig). */
  params?: Partial<UpscaleParams>
  /** false = niet in workers maar op de huidige thread rekenen. */
  useWorkers?: boolean
  /** Andere rekenmethode per tegel (aansluitpunt voor een geleerd model, zie core.ts). Rekent zonder workers. */
  backend?: TileBackend
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Het vergroten is afgebroken.', 'AbortError')
  const e = new Error('Het vergroten is afgebroken.')
  e.name = 'AbortError'
  return e
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** Reken alle tegels op de huidige thread uit, met adempauzes zodat het scherm blijft reageren. */
export async function upscaleRasterInline(src: Raster, width: number, height: number, opts: UpscaleOptions = {}): Promise<Raster> {
  checkUpscaleSize(src, width, height)
  if (opts.signal?.aborted) throw abortError()
  const p = resolveParams(opts.params)
  if (width === src.width && height === src.height) {
    opts.onProgress?.(1)
    return { width, height, data: src.data.slice(0, width * height * 4) }
  }
  const noiseSigma = p.method === 'detail' && p.noiseGate ? estimateNoiseSigma(src) : 0
  const out = allocOutput(width, height)
  const plans = planTiles(src.width, src.height, width, height, p)
  const backend = opts.backend ?? upscaleTile
  let last = Date.now()
  for (let i = 0; i < plans.length; i++) {
    const tile = await backend({ ...plans[i], patch: extractPatch(src, plans[i]), noiseSigma, params: p })
    blitTile(out, width, plans[i], tile)
    opts.onProgress?.((i + 1) / plans.length)
    if (Date.now() - last > 30) {
      await tick()
      last = Date.now()
    }
    if (opts.signal?.aborted) throw abortError()
  }
  return { width, height, data: out }
}

function workerCount(tiles: number): number {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4
  return Math.max(1, Math.min(6, cores - 1, tiles))
}

class WorkerFailure extends Error {}

function runInWorkers(src: Raster, width: number, height: number, p: UpscaleParams, opts: UpscaleOptions): Promise<Raster> {
  const noiseSigma = p.method === 'detail' && p.noiseGate ? estimateNoiseSigma(src) : 0
  const out = allocOutput(width, height)
  const plans = planTiles(src.width, src.height, width, height, p)
  const count = workerCount(plans.length)
  const workers: Worker[] = []
  return new Promise<Raster>((resolve, reject) => {
    let next = 0
    let done = 0
    let settled = false
    const finish = (err?: unknown) => {
      if (settled) return
      settled = true
      for (const w of workers) w.terminate()
      opts.signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve({ width, height, data: out })
    }
    const onAbort = () => finish(abortError())
    opts.signal?.addEventListener('abort', onAbort)

    const give = (w: Worker) => {
      if (settled || next >= plans.length) return
      const id = next++
      const plan: TilePlan = plans[id]
      const patch = extractPatch(src, plan)
      const job: TileJob = { ...plan, patch, noiseSigma, params: p }
      w.postMessage({ id, job }, [patch.buffer])
    }
    try {
      for (let i = 0; i < count; i++) {
        const w = new Worker(new URL('./upscale.worker.ts', import.meta.url), { type: 'module' })
        workers.push(w)
        w.onmessage = (e: MessageEvent<{ id: number; tile?: Uint16Array; error?: string }>) => {
          if (settled) return
          const { id, tile, error } = e.data
          if (!tile) return finish(new WorkerFailure(error ?? 'onbekende fout'))
          blitTile(out, width, plans[id], tile)
          done++
          opts.onProgress?.(done / plans.length)
          if (done === plans.length) finish()
          else give(w)
        }
        w.onerror = (e) => {
          e.preventDefault?.()
          finish(new WorkerFailure(e.message || 'worker kon niet starten'))
        }
        w.onmessageerror = () => finish(new WorkerFailure('bericht kon niet worden gelezen'))
      }
      for (const w of workers) give(w)
    } catch (err) {
      finish(new WorkerFailure(err instanceof Error ? err.message : String(err)))
    }
  })
}

/**
 * Vergroot een Raster naar width x height en houd fijne vezelstructuur scherp.
 * Alpha wordt mee vergroot (voorvermenigvuldigd, dus zonder donkere randjes).
 * Rekent in Web Workers; valt terug op de huidige thread als die er niet zijn.
 * Bij afbreken via `signal` wordt een fout met naam 'AbortError' gegooid.
 */
export async function upscaleRaster(raster: Raster, width: number, height: number, opts?: UpscaleOptions): Promise<Raster> {
  const o = opts ?? {}
  checkUpscaleSize(raster, width, height)
  if (o.signal?.aborted) throw abortError()
  const sameSize = width === raster.width && height === raster.height
  const canWork = typeof Worker !== 'undefined' && o.useWorkers !== false && !o.backend && !sameSize
  if (canWork) {
    try {
      return await runInWorkers(raster, width, height, resolveParams(o.params), o)
    } catch (err) {
      if (!(err instanceof WorkerFailure)) throw err
      // De workers werken hier niet (bijvoorbeeld geblokkeerd): reken dan zonder.
      console.warn('Opschalen: workers niet beschikbaar, er wordt zonder gerekend.', err.message)
    }
  }
  return upscaleRasterInline(raster, width, height, o)
}
