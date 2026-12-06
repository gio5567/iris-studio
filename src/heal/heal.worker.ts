// Worker: voert het herstellen uit buiten het scherm om, zodat de app niet bevriest.

import { runHealJob, type HealJob, type HealJobResult } from './job'

export interface HealRequest {
  id: number
  job: HealJob
}

export type HealResponse = { id: number; result: HealJobResult } | { id: number; error: string }

interface WorkerScope {
  onmessage: ((e: MessageEvent<HealRequest>) => void) | null
  postMessage(message: HealResponse, transfer?: Transferable[]): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (e) => {
  const { id, job } = e.data
  try {
    const result = runHealJob(job)
    scope.postMessage(
      { id, result },
      result.patches.map((p) => p.raster.data.buffer as ArrayBuffer),
    )
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
}
