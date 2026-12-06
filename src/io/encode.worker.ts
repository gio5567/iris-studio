// Web Worker die een Raster als PNG of TIFF codeert, zodat het venster blijft
// reageren. Zie encodeInWorker in ./encode.ts.

import { encodeLossless, type WorkerReply, type WorkerRequest } from './encodeCore'

const scope = self as unknown as {
  postMessage: (msg: WorkerReply, transfer?: Transferable[]) => void
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null
}

scope.onmessage = (ev) => {
  const { width, height, buffer, job } = ev.data
  try {
    const raster = { width, height, data: new Uint16Array(buffer) }
    let last = -1
    const parts = encodeLossless(raster, job, (fraction) => {
      // Niet vaker dan per procent melden.
      const pct = Math.floor(fraction * 100)
      if (pct !== last) {
        last = pct
        scope.postMessage({ type: 'progress', fraction })
      }
    })
    const buffers = parts.map((p) => (p.byteOffset === 0 && p.byteLength === p.buffer.byteLength ? p.buffer : p.slice().buffer))
    scope.postMessage({ type: 'done', parts: buffers, buffer }, [...new Set(buffers), buffer])
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err), buffer }, [buffer])
  }
}

scope.postMessage({ type: 'ready' })
