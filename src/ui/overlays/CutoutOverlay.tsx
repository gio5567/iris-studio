// Stap 2 in het werkvenster: de twee cirkels (iris en pupil) met handgrepen,
// en het penseel waarmee oogleden en wimpers worden weggeverfd.

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ellipsePoint, sceneToScreen } from '../../core/geometry'
import { updateActiveIris, useActiveIris, useStore } from '../../core/store'
import type { Ellipse, ViewTransform } from '../../core/types'
import type { OverlayProps } from '../steps/types'
import './CutoutOverlay.css'

type Which = 'iris' | 'pupil'

const MIN_RADIUS = 4

/** Een ellips telt als "ovaal" zodra breedte en hoogte merkbaar verschillen (zelfde regel als in het paneel). */
function isOval(e: Ellipse): boolean {
  return Math.abs(e.rx - e.ry) > Math.max(0.5, 0.002 * Math.max(e.rx, e.ry))
}

function Outline({ e, view, which }: { e: Ellipse; view: ViewTransform; which: Which }) {
  const [cx, cy] = sceneToScreen(view, e.cx, e.cy)
  const common = {
    cx,
    cy,
    rx: Math.max(0.5, e.rx * view.scale),
    ry: Math.max(0.5, e.ry * view.scale),
    transform: `rotate(${(e.rotation * 180) / Math.PI} ${cx} ${cy})`,
  }
  return (
    <>
      <ellipse className="cutout-outline is-halo" {...common} />
      <ellipse className={`cutout-outline is-${which}`} {...common} />
    </>
  )
}

/**
 * Start een sleepbeweging op een handgreep. De hele beweging is een stap voor
 * ongedaan maken. `move` krijgt de muispositie in fotopixels.
 */
function useHandleDrag(toScene: OverlayProps['toScene']) {
  const toSceneRef = useRef(toScene)
  useEffect(() => {
    toSceneRef.current = toScene
  })
  return (e: ReactPointerEvent<SVGGElement>, makeMove: (x: number, y: number) => (x: number, y: number) => void) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const el = e.currentTarget
    const [x0, y0] = toSceneRef.current(e.clientX, e.clientY)
    const move = makeMove(x0, y0)
    const id = e.pointerId
    try {
      el.setPointerCapture(id)
    } catch {
      /* de aanwijzer is al losgelaten */
    }
    el.classList.add('is-dragging')
    useStore.getState().beginGesture()
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      const [x, y] = toSceneRef.current(ev.clientX, ev.clientY)
      move(x, y)
    }
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onEnd)
      el.removeEventListener('pointercancel', onEnd)
      el.classList.remove('is-dragging')
      useStore.getState().endGesture()
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', onEnd)
    el.addEventListener('pointercancel', onEnd)
  }
}

function patchEllipse(which: Which, patch: Partial<Ellipse>) {
  updateActiveIris((i) => {
    Object.assign(i.geometry[which], patch)
    i.geometry.autoDetected = false
  })
}

function GeometryHandles({ iris, pupil, view, toScene }: { iris: Ellipse; pupil: Ellipse; view: ViewTransform; toScene: OverlayProps['toScene'] }) {
  const startDrag = useHandleDrag(toScene)
  const pupilScreenR = Math.min(pupil.rx, pupil.ry) * view.scale
  // Bij ver uitzoomen worden de grepen in het midden kleiner, zodat ze de
  // bolletjes op de pupilrand niet in de weg zitten.
  const k = Math.min(1, Math.max(0.55, pupilScreenR / 80))

  const moveCentre = (which: Which, e: Ellipse) => (ev: ReactPointerEvent<SVGGElement>) =>
    startDrag(ev, (x0, y0) => {
      const ox = e.cx - x0
      const oy = e.cy - y0
      return (x, y) => patchEllipse(which, { cx: x + ox, cy: y + oy })
    })

  const resize = (which: Which, e: Ellipse, axis: 0 | 1) => (ev: ReactPointerEvent<SVGGElement>) =>
    startDrag(ev, (x0, y0) => {
      if (!isOval(e)) {
        // Rond: de cirkel blijft rond.
        const r0 = (e.rx + e.ry) / 2
        const off = r0 - Math.hypot(x0 - e.cx, y0 - e.cy)
        return (x, y) => {
          const r = Math.max(MIN_RADIUS, Math.hypot(x - e.cx, y - e.cy) + off)
          patchEllipse(which, { rx: r, ry: r })
        }
      }
      // Ovaal: dit bolletje verandert alleen zijn eigen as.
      const ux = axis === 0 ? Math.cos(e.rotation) : -Math.sin(e.rotation)
      const uy = axis === 0 ? Math.sin(e.rotation) : Math.cos(e.rotation)
      const along = (x: number, y: number) => Math.abs((x - e.cx) * ux + (y - e.cy) * uy)
      const off = (axis === 0 ? e.rx : e.ry) - along(x0, y0)
      return (x, y) => {
        const r = Math.max(MIN_RADIUS, along(x, y) + off)
        patchEllipse(which, axis === 0 ? { rx: r } : { ry: r })
      }
    })

  const edgeHandles = (which: Which, e: Ellipse, knob: number, hit: number) =>
    [0, 1, 2, 3].map((n) => {
      const [sx, sy] = sceneToScreen(view, ...ellipsePoint(e, (n * Math.PI) / 2))
      const axis = (n % 2) as 0 | 1
      const name = which === 'iris' ? 'buitenste cirkel (iris)' : 'binnenste cirkel (pupil)'
      return (
        <g key={`${which}${n}`} className={`cutout-handle is-${which}`} style={{ cursor: axis === 0 ? 'ew-resize' : 'ns-resize' }} onPointerDown={resize(which, e, axis)}>
          <title>{`Sleep om de ${name} groter of kleiner te maken`}</title>
          <circle className="hit" cx={sx} cy={sy} r={hit} />
          <circle className="knob" cx={sx} cy={sy} r={knob} />
        </g>
      )
    })

  const [icx, icy] = sceneToScreen(view, iris.cx, iris.cy)
  const [pcx, pcy] = sceneToScreen(view, pupil.cx, pupil.cy)
  const ringR = 25 * k
  const dotR = 12 * k
  const arm = 6 * k

  return (
    <>
      {edgeHandles('iris', iris, 12, 22)}
      {edgeHandles('pupil', pupil, Math.max(7, 10 * k), Math.max(12, 18 * k))}

      {/* Midden van de buitenste cirkel: een ring. */}
      <g className="cutout-handle is-iris" style={{ cursor: 'move' }} onPointerDown={moveCentre('iris', iris)}>
        <title>Sleep de ring om de buitenste cirkel (iris) te verplaatsen</title>
        <circle className="hit" cx={icx} cy={icy} r={ringR + 8 * k} />
        <circle className="ring-halo" cx={icx} cy={icy} r={ringR} strokeWidth={11 * k} />
        <circle className="ring" cx={icx} cy={icy} r={ringR} strokeWidth={6 * k} />
      </g>

      {/* Midden van de binnenste cirkel: een stip, bovenop de ring. */}
      <g className="cutout-handle is-pupil" style={{ cursor: 'move' }} onPointerDown={moveCentre('pupil', pupil)}>
        <title>Sleep de stip om de binnenste cirkel (pupil) te verplaatsen</title>
        <circle className="hit" cx={pcx} cy={pcy} r={dotR + 3} />
        <circle className="knob" cx={pcx} cy={pcy} r={dotR} />
        <path className="glyph" d={`M${pcx - arm} ${pcy}H${pcx + arm}M${pcx} ${pcy - arm}V${pcy + arm}`} />
      </g>
    </>
  )
}

function BrushLayer({ iris, pupil, view, toScene }: { iris: Ellipse; pupil: Ellipse; view: ViewTransform; toScene: OverlayProps['toScene'] }) {
  const brush = useStore((s) => s.ui.brush)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const stroke = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  const finish = () => {
    if (!stroke.current) return
    stroke.current = null
    useStore.getState().endGesture()
  }
  // Wordt het penseel weggehaald midden in een streek, sluit de streek dan netjes af.
  useEffect(() => finish, []) // eslint-disable-line

  const local = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || stroke.current) return
    e.stopPropagation()
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* de aanwijzer is al losgelaten */
    }
    const [x, y] = toScene(e.clientX, e.clientY)
    const b = useStore.getState().ui.brush
    useStore.getState().beginGesture()
    // Het beginpunt staat er twee keer in, zodat ook een enkele klik een stip geeft.
    updateActiveIris((i) => {
      i.geometry.maskStrokes.push({ mode: b.mode, size: b.size, softness: b.softness, points: [x, y, x, y] })
    })
    stroke.current = { pointerId: e.pointerId, x, y }
    setCursor(local(e))
  }

  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    setCursor(local(e))
    const s = stroke.current
    if (!s || s.pointerId !== e.pointerId) return
    const [x, y] = toScene(e.clientX, e.clientY)
    const size = useStore.getState().ui.brush.size
    // Niet elk muisstapje bewaren: een nieuw punt per stukje van de penseelbreedte is genoeg.
    if (Math.hypot(x - s.x, y - s.y) < Math.max(1 / view.scale, size * 0.08)) return
    s.x = x
    s.y = y
    updateActiveIris((i) => {
      const last = i.geometry.maskStrokes[i.geometry.maskStrokes.length - 1]
      if (last) last.points.push(x, y)
    })
  }

  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (stroke.current?.pointerId === e.pointerId) finish()
  }

  const r = Math.max(2, (brush.size / 2) * view.scale)
  const core = r * (1 - brush.softness)

  return (
    <div
      className="overlay-capture cutout-brush-layer"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onLostPointerCapture={onUp}
      onPointerLeave={() => !stroke.current && setCursor(null)}
    >
      <svg className="cutout-svg is-passive" aria-hidden="true">
        <Outline e={iris} view={view} which="iris" />
        <Outline e={pupil} view={view} which="pupil" />
        {cursor && (
          <g>
            <circle className="cutout-brush is-halo" cx={cursor.x} cy={cursor.y} r={r} />
            <circle className={`cutout-brush is-line is-${brush.mode}`} cx={cursor.x} cy={cursor.y} r={r} />
            {brush.softness > 0.05 && core > 3 && <circle className="cutout-brush is-core" cx={cursor.x} cy={cursor.y} r={core} />}
          </g>
        )}
      </svg>
    </div>
  )
}

export function CutoutOverlay({ view, toScene }: OverlayProps) {
  const item = useActiveIris()
  const tool = useStore((s) => s.ui.tool)
  if (!item) return null
  const { iris, pupil } = item.geometry

  if (tool === 'mask') return <BrushLayer iris={iris} pupil={pupil} view={view} toScene={toScene} />

  const passive = tool === 'pan'
  return (
    <svg className={`cutout-svg${passive ? ' is-passive' : ''}`}>
      <Outline e={iris} view={view} which="iris" />
      <Outline e={pupil} view={view} which="pupil" />
      {!passive && <GeometryHandles iris={iris} pupil={pupil} view={view} toScene={toScene} />}
    </svg>
  )
}
