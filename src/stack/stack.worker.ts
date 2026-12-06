// Worker voor focus stacking. Houdt een FocusStacker vast en krijgt de foto's
// een voor een toegestuurd, zodat er nooit meer dan een foto tegelijk in de
// worker staat (naast het resultaat).
import { FocusStacker, StackError, type StackParams } from './stacker'

export type StackRequest =
  | { type: 'frame'; width: number; height: number; data: Uint16Array; params?: Partial<StackParams> }
  | { type: 'finish' }

export type StackReply =
  | { type: 'progress'; fraction: number }
  | { type: 'frameDone'; used: boolean; transform: { dx: number; dy: number; scale: number; rotation: number; score: number }; framesUsed: number }
  | { type: 'result'; width: number; height: number; data: Uint16Array }
  | { type: 'error'; message: string; code?: StackError['code'] }

interface WorkerScope {
  onmessage: ((e: MessageEvent<StackRequest>) => void) | null
  postMessage(message: StackReply, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope
let stacker: FocusStacker | null = null

scope.onmessage = (e) => {
  const msg = e.data
  try {
    if (msg.type === 'frame') {
      if (!stacker) stacker = new FocusStacker(msg.width, msg.height, msg.params)
      let last = 0
      const res = stacker.addFrame({ width: msg.width, height: msg.height, data: msg.data }, (fraction) => {
        const now = Date.now()
        if (now - last > 60) {
          last = now
          scope.postMessage({ type: 'progress', fraction }, [])
        }
      })
      scope.postMessage({ type: 'frameDone', used: res.used, transform: res.transform, framesUsed: stacker.framesUsed }, [])
    } else {
      if (!stacker) throw new StackError('count', 'Er zijn geen foto\'s om samen te voegen.')
      const r = stacker.finish()
      stacker = null
      scope.postMessage({ type: 'result', width: r.width, height: r.height, data: r.data }, [r.data.buffer])
    }
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err), code: err instanceof StackError ? err.code : undefined }, [])
  }
}
