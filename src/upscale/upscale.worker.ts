// Worker voor het opschalen: rekent een tegel per bericht uit.
// Het hoofdprogramma (index.ts) verdeelt de tegels over meerdere workers.
import { upscaleTile, type TileJob } from './core'

interface WorkerScope {
  onmessage: ((e: MessageEvent<{ id: number; job: TileJob }>) => void) | null
  postMessage(message: unknown, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (e) => {
  const { id, job } = e.data
  try {
    const tile = upscaleTile(job)
    scope.postMessage({ id, tile }, [tile.buffer])
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) }, [])
  }
}
