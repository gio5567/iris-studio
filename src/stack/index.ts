// Focus stacking: meerdere foto's van hetzelfde oog, elk op een iets andere
// afstand scherpgesteld, samenvoegen tot een beeld dat overal scherp is.
// De rekenkern staat in stacker.ts en align.ts (los te testen); hier wordt het
// werk in een Web Worker gedaan, met voortgang en afbreken.
import type { Raster } from '../core/types'
import { FocusStacker, MISMATCH_MESSAGE, StackError, type FrameResult, type StackParams, type StackResult } from './stacker'
import type { StackReply, StackRequest } from './stack.worker'

export { FocusStacker, StackError, focusStackSync, DEFAULT_STACK_PARAMS } from './stacker'
export type { FrameResult, StackParams, StackResult } from './stacker'
export type { StackTransform } from './align'

export interface StackOptions {
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
  /** Fijnregeling (standaard niet nodig). */
  params?: Partial<StackParams>
  /** false = niet in een worker maar op de huidige thread rekenen. */
  useWorkers?: boolean
}

export interface StackFramesOptions extends StackOptions {
  /**
   * true = de foto's uit `loadFrame` mogen worden weggegeven aan de worker
   * (ze zijn daarna leeg). Scheelt een kopie van elke foto.
   */
  ownsFrames?: boolean
  /** Deel van de tijd per foto dat het inlezen kost (0..0.9), voor een eerlijke voortgangsbalk. */
  loadShare?: number
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Het samenvoegen is afgebroken.', 'AbortError')
  const e = new Error('Het samenvoegen is afgebroken.')
  e.name = 'AbortError'
  return e
}

class WorkerFailure extends Error {}

interface Session {
  add(frame: Raster, transfer: boolean, onProgress: (f: number) => void): Promise<FrameResult & { framesUsed: number }>
  finish(): Promise<Raster>
  dispose(): void
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function inlineSession(params?: Partial<StackParams>): Session {
  let stacker: FocusStacker | null = null
  return {
    async add(frame, _transfer, onProgress) {
      await tick()
      if (!stacker) stacker = new FocusStacker(frame.width, frame.height, params)
      const r = stacker.addFrame(frame, onProgress)
      return { ...r, framesUsed: stacker.framesUsed }
    },
    async finish() {
      if (!stacker) throw new StackError('count', 'Er zijn geen foto\'s om samen te voegen.')
      return stacker.finish()
    },
    dispose() {
      stacker = null
    },
  }
}

function workerSession(params?: Partial<StackParams>): Session {
  let worker: Worker
  try {
    worker = new Worker(new URL('./stack.worker.ts', import.meta.url), { type: 'module' })
  } catch (err) {
    throw new WorkerFailure(err instanceof Error ? err.message : String(err))
  }
  let pending: { resolve: (r: StackReply) => void; reject: (e: unknown) => void; onProgress?: (f: number) => void } | null = null
  worker.onmessage = (e: MessageEvent<StackReply>) => {
    const msg = e.data
    if (!pending) return
    if (msg.type === 'progress') return pending.onProgress?.(msg.fraction)
    const p = pending
    pending = null
    if (msg.type === 'error') p.reject(msg.code ? new StackError(msg.code, msg.message) : new Error(msg.message))
    else p.resolve(msg)
  }
  const fail = (text: string) => {
    const p = pending
    pending = null
    p?.reject(new WorkerFailure(text))
  }
  worker.onerror = (e) => {
    e.preventDefault?.()
    fail(e.message || 'worker kon niet starten')
  }
  worker.onmessageerror = () => fail('bericht kon niet worden gelezen')
  const call = (msg: StackRequest, transfer: Transferable[], onProgress?: (f: number) => void) =>
    new Promise<StackReply>((resolve, reject) => {
      pending = { resolve, reject, onProgress }
      try {
        worker.postMessage(msg, transfer)
      } catch (err) {
        pending = null
        reject(new WorkerFailure(err instanceof Error ? err.message : String(err)))
      }
    })
  return {
    async add(frame, transfer, onProgress) {
      const r = await call({ type: 'frame', width: frame.width, height: frame.height, data: frame.data, params }, transfer ? [frame.data.buffer] : [], onProgress)
      if (r.type !== 'frameDone') throw new WorkerFailure('onverwacht antwoord')
      return { used: r.used, transform: r.transform, framesUsed: r.framesUsed }
    },
    async finish() {
      const r = await call({ type: 'finish' }, [])
      if (r.type !== 'result') throw new WorkerFailure('onverwacht antwoord')
      return { width: r.width, height: r.height, data: r.data }
    },
    dispose() {
      worker.terminate()
      const p = pending
      pending = null
      p?.reject(abortError())
    },
  }
}

/** De volgorde van verwerken: de middelste foto eerst (die wordt de referentie), dan de rest. */
export function stackOrder(count: number): number[] {
  const mid = Math.floor((count - 1) / 2)
  const order = [mid]
  for (let i = 0; i < count; i++) if (i !== mid) order.push(i)
  return order
}

/**
 * Focus stacking waarbij de foto's pas worden opgehaald als ze aan de beurt
 * zijn (`loadFrame(i)`, elke foto precies een keer). Zo hoeven nooit alle
 * foto's tegelijk in het geheugen te staan.
 */
export async function focusStackFrames(count: number, loadFrame: (index: number) => Promise<Raster>, opts: StackFramesOptions = {}): Promise<StackResult> {
  if (count < 2) throw new StackError('count', 'Kies minstens twee foto\'s van hetzelfde oog om samen te voegen.')
  const { signal, onProgress } = opts
  if (signal?.aborted) throw abortError()
  const loadShare = Math.min(0.9, Math.max(0, opts.loadShare ?? 0))
  const order = stackOrder(count)
  const frames: FrameResult[] = new Array(count)
  let session: Session | null = null
  let usingWorker = false
  if (typeof Worker !== 'undefined' && opts.useWorkers !== false) {
    try {
      session = workerSession(opts.params)
      usingWorker = true
    } catch (err) {
      if (!(err instanceof WorkerFailure)) throw err
    }
  }
  if (!session) session = inlineSession(opts.params)
  const onAbort = () => session?.dispose()
  signal?.addEventListener('abort', onAbort)
  try {
    let used = 0
    for (let k = 0; k < count; k++) {
      const idx = order[k]
      const report = (f: number) => onProgress?.((k + f) / count)
      report(0)
      let frame = await loadFrame(idx)
      if (signal?.aborted) throw abortError()
      report(loadShare)
      const prog = (f: number) => report(loadShare + (1 - loadShare) * Math.min(1, f) * 0.98)
      let res: FrameResult & { framesUsed: number }
      try {
        res = await session.add(frame, usingWorker && !!opts.ownsFrames, prog)
      } catch (err) {
        if (signal?.aborted) throw abortError()
        if (err instanceof StackError) err.frameIndex = idx
        if (!(err instanceof WorkerFailure) || k > 0) throw err
        // De worker werkt hier niet: begin opnieuw op de huidige thread.
        console.warn('Focus stacking: worker niet beschikbaar, er wordt zonder gerekend.', err.message)
        session.dispose()
        session = inlineSession(opts.params)
        usingWorker = false
        if (frame.data.length === 0) frame = await loadFrame(idx)
        res = await session.add(frame, false, prog)
      }
      if (signal?.aborted) throw abortError()
      frames[idx] = { used: res.used, transform: res.transform }
      used = res.framesUsed
    }
    if (used < 2) throw new StackError('mismatch', MISMATCH_MESSAGE)
    const raster = await session.finish()
    onProgress?.(1)
    return { raster, frames }
  } catch (err) {
    if (signal?.aborted) throw abortError()
    if (err instanceof WorkerFailure) throw new Error('Het samenvoegen is onverwacht gestopt. Probeer het opnieuw, eventueel met minder foto\'s.')
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
    session.dispose()
  }
}

/** Zoals focusStack, maar geeft ook per foto de gevonden ligging terug. */
export async function focusStackDetailed(rasters: Raster[], opts?: StackOptions): Promise<StackResult> {
  if (rasters.length >= 2) {
    const { width, height } = rasters[0]
    const bad = rasters.findIndex((r) => r.width !== width || r.height !== height)
    if (bad > 0) {
      throw new StackError('size', `De foto's zijn niet even groot (${width} x ${height} en ${rasters[bad].width} x ${rasters[bad].height}). Kies foto's die met dezelfde camera en instellingen zijn gemaakt.`, bad)
    }
  }
  return focusStackFrames(rasters.length, async (i) => rasters[i], { ...opts, ownsFrames: false })
}

/**
 * Focus stacking: lijn meerdere foto's van hetzelfde oog (met net andere
 * scherpstelling) uit en voeg ze samen tot een beeld dat overal scherp is.
 * Alle rasters moeten even groot zijn. De middelste foto is de referentie:
 * het resultaat heeft diens uitsnede. Bij afbreken via `signal` wordt een
 * fout met naam 'AbortError' gegooid; andere fouten hebben een melding in
 * gewoon Nederlands (StackError).
 */
export async function focusStack(rasters: Raster[], opts?: StackOptions): Promise<Raster> {
  return (await focusStackDetailed(rasters, opts)).raster
}
