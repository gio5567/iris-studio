// Het herstelpenseel in het werkvenster van stap 3: de gebruiker verft over
// een reflectie; bij loslaten wordt het geverfde gebied hersteld.

import { useRef, useState } from 'react'
import { useStore } from '../core/store'
import type { OverlayProps } from '../ui/steps/types'
import { healStroke } from './actions'

export function HealOverlay(props: OverlayProps) {
  const tool = useStore((s) => s.ui.tool)
  const hasIris = useStore((s) => s.project.irises.some((i) => i.id === s.ui.activeIrisId))
  if (tool !== 'heal' || !hasIris) return null
  // Een eigen onderdeel, zodat een half geverfde streek vervalt als het penseel uitgaat.
  return <HealBrush {...props} />
}

function HealBrush({ view, toScene }: OverlayProps) {
  const size = useStore((s) => s.ui.brush.size)
  const busy = useStore((s) => s.ui.busy !== null)

  /** Muispositie in fotopixels, of null als de muis buiten het venster is. */
  const [cursor, setCursor] = useState<[number, number] | null>(null)
  /** De streek die wordt geverfd of op herstel wacht, in fotopixels. */
  const [stroke, setStroke] = useState<number[] | null>(null)
  const drawing = useRef<{ pointerId: number; points: number[] } | null>(null)

  const toScreen = (x: number, y: number): [number, number] => [x * view.scale + view.tx, y * view.scale + view.ty]
  const radius = Math.max(2, (size / 2) * view.scale)

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy || drawing.current) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = toScene(e.clientX, e.clientY)
    drawing.current = { pointerId: e.pointerId, points: [p[0], p[1]] }
    setCursor(p)
    setStroke([p[0], p[1]])
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = toScene(e.clientX, e.clientY)
    setCursor(p)
    const d = drawing.current
    if (!d || d.pointerId !== e.pointerId) return
    const n = d.points.length
    // Alleen een nieuw punt als de muis een stukje is opgeschoven.
    if (Math.hypot(p[0] - d.points[n - 2], p[1] - d.points[n - 1]) < Math.max(1, size * 0.08)) return
    d.points.push(p[0], p[1])
    setStroke(d.points.slice())
  }

  const finish = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drawing.current
    if (!d || d.pointerId !== e.pointerId) return
    drawing.current = null
    if (cancelled) {
      setStroke(null)
      return
    }
    const points = d.points
    // De streek blijft zichtbaar tot het herstel klaar is.
    void healStroke(points, size).finally(() => setStroke(null))
  }

  const strokeScreen = stroke
    ? Array.from({ length: stroke.length >> 1 }, (_, i) => toScreen(stroke[i * 2], stroke[i * 2 + 1]))
    : null
  const c = cursor ? toScreen(cursor[0], cursor[1]) : null

  return (
    <div
      className="overlay-capture"
      style={{ cursor: busy ? 'progress' : 'crosshair', touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onPointerLeave={() => {
        if (!drawing.current) setCursor(null)
      }}
    >
      <svg aria-hidden="true" style={{ pointerEvents: 'none' }}>
        {strokeScreen && strokeScreen.length === 1 && (
          <circle cx={strokeScreen[0][0]} cy={strokeScreen[0][1]} r={radius} fill="var(--accent)" opacity={busy ? 0.3 : 0.45} />
        )}
        {strokeScreen && strokeScreen.length > 1 && (
          <polyline
            points={strokeScreen.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={radius * 2}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={busy ? 0.3 : 0.45}
          />
        )}
        {c && !busy && (
          <>
            <circle cx={c[0]} cy={c[1]} r={radius} fill="none" stroke="rgba(0, 0, 0, 0.7)" strokeWidth={3} />
            <circle cx={c[0]} cy={c[1]} r={radius} fill="none" stroke="var(--text)" strokeWidth={1.5} />
          </>
        )}
      </svg>
    </div>
  )
}
