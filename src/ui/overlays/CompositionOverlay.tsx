// Overlay van de stappen Omgeving en Compositie: irissen en teksten kiezen,
// verslepen, groter/kleiner maken en draaien, met hulplijnen naar het midden.
import { useCallback, useEffect, useRef, useState } from 'react'
import { textBox } from '../../compose/text'
import { clamp, compSceneSize, placementInScene, sceneToScreen } from '../../core/geometry'
import { useStore } from '../../core/store'
import type { Id, Placement, TextLayer } from '../../core/types'
import type { OverlayProps } from '../steps/types'
import './composition-overlay.css'

/** Afstand (schermpixels) waarbinnen een iris of tekst naar een hulplijn springt. */
const SNAP_PX = 9
/** Zoveel pixels moet de muis bewegen voor het slepen begint (een klik verschuift niets). */
const DEAD_ZONE_PX = 3
const HANDLE_R = 11
const GRAB_R = 20
const ROTATE_STEM_PX = 44
/** Draaien springt naar een rechte stand binnen deze hoek. */
const ROTATE_SNAP = (4 * Math.PI) / 180

type DragKind = 'move' | 'resize' | 'rotate'
type Target = { type: 'placement' | 'text'; id: Id }

interface Drag {
  kind: DragKind
  target: Target
  startClient: [number, number]
  startScene: [number, number]
  /** Middelpunt (iris) of ankerpunt (tekst) in scene-eenheden bij de start. */
  anchor: [number, number]
  /** Midden van het tekstvak ten opzichte van het ankerpunt; [0, 0] voor een iris. */
  boxOffset: [number, number]
  origPlacement?: Placement
  origText?: TextLayer
  moved: boolean
}

interface Guides {
  v: number[]
  h: number[]
}

const NO_GUIDES: Guides = { v: [], h: [] }

function snap(value: number, candidates: number[], threshold: number): { value: number; guide: number | null } {
  let best: number | null = null
  for (const c of candidates) {
    if (Math.abs(c - value) <= threshold && (best === null || Math.abs(c - value) < Math.abs(best - value))) best = c
  }
  return best === null ? { value, guide: null } : { value: best, guide: best }
}

export function CompositionOverlay({ view, toScene }: OverlayProps) {
  const comp = useStore((s) => s.project.composition)
  const irises = useStore((s) => s.project.irises)
  const selection = useStore((s) => s.ui.selection)
  const [guides, setGuides] = useState<Guides>(NO_GUIDES)
  const [dragKind, setDragKind] = useState<DragKind | null>(null)
  const drag = useRef<Drag | null>(null)
  // De nieuwste waarden, voor de muisluisteraars die tijdens het slepen aan het venster hangen.
  const live = useRef({ view, toScene })
  live.current = { view, toScene }

  const scene = compSceneSize(comp)
  const toScreen = (x: number, y: number) => sceneToScreen(view, x, y)

  // --- slepen ---------------------------------------------------------------
  const onMove = useCallback((e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const { view: v, toScene: ts } = live.current
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.startClient[0], e.clientY - d.startClient[1]) < DEAD_ZONE_PX) return
      d.moved = true
    }
    const [px, py] = ts(e.clientX, e.clientY)
    const state = useStore.getState()
    const c = state.project.composition
    const sc = compSceneSize(c)
    const threshold = SNAP_PX / v.scale
    const cx = d.anchor[0] + d.boxOffset[0]
    const cy = d.anchor[1] + d.boxOffset[1]

    if (d.kind === 'move') {
      // Hulplijnen: het midden van het doek en de middens van de andere irissen.
      const others = c.placements.filter((p) => !(d.target.type === 'placement' && p.irisId === d.target.id)).map((p) => placementInScene(c, p))
      const candV = e.altKey ? [] : [sc.width / 2, ...others.map((o) => o.cx)]
      const candH = e.altKey ? [] : d.target.type === 'placement' ? [sc.height / 2, ...others.map((o) => o.cy)] : [sc.height / 2]
      const sx = snap(cx + px - d.startScene[0], candV, threshold)
      const sy = snap(cy + py - d.startScene[1], candH, threshold)
      setGuides({ v: sx.guide === null ? [] : [sx.guide], h: sy.guide === null ? [] : [sy.guide] })
      const nx = (sx.value - d.boxOffset[0]) / sc.width
      const ny = (sy.value - d.boxOffset[1]) / sc.height
      state.update((p) => {
        if (d.target.type === 'placement') {
          const pl = p.composition.placements.find((x) => x.irisId === d.target.id)
          if (!pl) return
          pl.x = nx
          pl.y = ny
          p.composition.template = 'free'
        } else {
          const t = p.composition.texts.find((x) => x.id === d.target.id)
          if (!t) return
          t.x = nx
          t.y = ny
        }
      })
      return
    }

    if (d.kind === 'resize') {
      const start = Math.max(1e-3, Math.hypot(d.startScene[0] - cx, d.startScene[1] - cy))
      const factor = Math.hypot(px - cx, py - cy) / start
      state.update((p) => {
        if (d.origPlacement) {
          const pl = p.composition.placements.find((x) => x.irisId === d.target.id)
          if (!pl) return
          pl.size = clamp(d.origPlacement.size * factor, 0.04, 3)
          p.composition.template = 'free'
        } else if (d.origText) {
          const t = p.composition.texts.find((x) => x.id === d.target.id)
          if (t) t.size = clamp(d.origText.size * factor, 0.008, 0.6)
        }
      })
      return
    }

    const orig = d.origPlacement
    if (d.kind === 'rotate' && orig) {
      const a0 = Math.atan2(d.startScene[1] - cy, d.startScene[0] - cx)
      const a1 = Math.atan2(py - cy, px - cx)
      let rotation = orig.rotation + (a1 - a0)
      rotation = Math.atan2(Math.sin(rotation), Math.cos(rotation)) // terug naar -180..180 graden
      if (!e.altKey) {
        const quarter = Math.round(rotation / (Math.PI / 2)) * (Math.PI / 2)
        if (Math.abs(rotation - quarter) < ROTATE_SNAP) rotation = quarter
      }
      state.update((p) => {
        const pl = p.composition.placements.find((x) => x.irisId === d.target.id)
        if (!pl) return
        pl.rotation = rotation
        // De zachte overgang naar de buur-iris blijft op zijn plek op het doek.
        if (pl.clip && orig.clip) pl.clip.angle = orig.clip.angle - (rotation - orig.rotation)
      })
    }
  }, [])

  const onUp = useCallback(() => {
    if (!drag.current) return
    drag.current = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    setGuides(NO_GUIDES)
    setDragKind(null)
    useStore.getState().endGesture()
  }, [onMove])

  // Verdwijnt de overlay midden in een sleepbeweging (andere stap), sluit dan netjes af.
  useEffect(() => () => onUp(), [onUp])

  const startDrag = (e: React.PointerEvent, kind: DragKind, target: Target) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const state = useStore.getState()
    const c = state.project.composition
    state.setUi(target.type === 'placement' ? { selection: target, activeIrisId: target.id } : { selection: target })
    const d: Drag = { kind, target, startClient: [e.clientX, e.clientY], startScene: toScene(e.clientX, e.clientY), anchor: [0, 0], boxOffset: [0, 0], moved: false }
    if (target.type === 'placement') {
      const pl = c.placements.find((p) => p.irisId === target.id)
      if (!pl) return
      const s = placementInScene(c, pl)
      d.anchor = [s.cx, s.cy]
      d.origPlacement = { ...pl, clip: pl.clip && { ...pl.clip } }
    } else {
      const t = c.texts.find((x) => x.id === target.id)
      if (!t) return
      const sc = compSceneSize(c)
      const box = textBox(c, t)
      d.anchor = [t.x * sc.width, t.y * sc.height]
      d.boxOffset = [box.x + box.width / 2 - d.anchor[0], box.y + box.height / 2 - d.anchor[1]]
      d.origText = { ...t }
    }
    drag.current = d
    setDragKind(kind)
    state.beginGesture()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // --- klik op lege ruimte: niets meer gekozen -----------------------------
  useEffect(() => {
    let down: [number, number] | null = null
    const isStage = (t: EventTarget | null) => t instanceof HTMLElement && (t.classList.contains('stage-canvas') || t.classList.contains('stage'))
    const onDown = (e: PointerEvent) => {
      down = e.button === 0 && isStage(e.target) ? [e.clientX, e.clientY] : null
    }
    const onRelease = (e: PointerEvent) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) {
        const { ui, setUi } = useStore.getState()
        if (ui.selection && ui.selection.type !== 'effect') setUi({ selection: null })
      }
      down = null
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('pointerup', onRelease)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onRelease)
    }
  }, [])

  // --- tekenen --------------------------------------------------------------
  const handle = (key: string, x: number, y: number, kind: DragKind, target: Target, cursor: string, title: string) => (
    <g key={key} className={`co-handle${kind === 'rotate' ? ' co-rotate' : ''}${dragKind === kind ? ' is-dragging' : ''}`} style={{ cursor }} onPointerDown={(e) => startDrag(e, kind, target)}>
      <title>{title}</title>
      <circle className="co-grab" cx={x} cy={y} r={GRAB_R} />
      <circle className="co-knob" cx={x} cy={y} r={kind === 'rotate' ? HANDLE_R + 3 : HANDLE_R} />
      {kind === 'rotate' && <path className="co-rotate-icon" d={`M ${x - 5.5} ${y + 2} A 6 6 0 1 1 ${x + 2} ${y + 5.6} M ${x + 2} ${y + 5.6} l 4.2 -1 M ${x + 2} ${y + 5.6} l 1.4 -4`} />}
    </g>
  )

  const selPlacement = selection?.type === 'placement' ? comp.placements.find((p) => p.irisId === selection.id) : undefined
  const selText = selection?.type === 'text' ? comp.texts.find((t) => t.id === selection.id) : undefined

  let selectedUi: React.ReactNode = null
  if (selPlacement) {
    const s = placementInScene(comp, selPlacement)
    const [cx, cy] = toScreen(s.cx, s.cy)
    const r = s.radius * view.scale
    const cos = Math.cos(selPlacement.rotation)
    const sin = Math.sin(selPlacement.rotation)
    const local = (lx: number, ly: number): [number, number] => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]
    const corners = [local(-r, -r), local(r, -r), local(r, r), local(-r, r)]
    const top = local(0, -r)
    const knob = local(0, -r - ROTATE_STEM_PX)
    const target: Target = { type: 'placement', id: selPlacement.irisId }
    const name = irises.find((i) => i.id === selPlacement.irisId)?.name
    selectedUi = (
      <g>
        <circle className="co-outline-shadow" cx={cx} cy={cy} r={r} />
        <circle className="co-outline" cx={cx} cy={cy} r={r} />
        <polygon className="co-box" points={corners.map((c) => c.join(',')).join(' ')} />
        <line className="co-stem" x1={top[0]} y1={top[1]} x2={knob[0]} y2={knob[1]} />
        {name && dragKind === null && (
          <text className="co-label" x={cx} y={cy + r * Math.max(Math.abs(cos) + Math.abs(sin), 1) + 30} textAnchor="middle">
            {name}
          </text>
        )}
        {corners.map((c, i) => handle(`c${i}`, c[0], c[1], 'resize', target, 'nwse-resize', 'Sleep om de iris groter of kleiner te maken'))}
        {handle('rot', knob[0], knob[1], 'rotate', target, 'grab', 'Sleep om de iris te draaien')}
      </g>
    )
  } else if (selText) {
    const box = textBox(comp, selText)
    const pad = 6
    const [x0, y0] = toScreen(box.x, box.y)
    const w = box.width * view.scale
    const h = Math.max(24, box.height * view.scale)
    const target: Target = { type: 'text', id: selText.id }
    const corners: [number, number][] = [
      [x0 - pad, y0 - pad],
      [x0 + w + pad, y0 - pad],
      [x0 + w + pad, y0 + h + pad],
      [x0 - pad, y0 + h + pad],
    ]
    selectedUi = (
      <g>
        <rect className="co-outline-shadow" x={x0 - pad} y={y0 - pad} width={w + 2 * pad} height={h + 2 * pad} rx={4} />
        <rect className="co-outline" x={x0 - pad} y={y0 - pad} width={w + 2 * pad} height={h + 2 * pad} rx={4} />
        {corners.map((c, i) => handle(`t${i}`, c[0], c[1], 'resize', target, i % 2 === 0 ? 'nwse-resize' : 'nesw-resize', 'Sleep om de tekst groter of kleiner te maken'))}
      </g>
    )
  }

  const [gx0, gy0] = toScreen(0, 0)
  const [gx1, gy1] = toScreen(scene.width, scene.height)

  return (
    <svg>
      {comp.placements.map((p) => {
        const s = placementInScene(comp, p)
        const [cx, cy] = toScreen(s.cx, s.cy)
        return (
          <circle key={p.irisId} className="co-hit" cx={cx} cy={cy} r={Math.max(14, s.radius * view.scale)} onPointerDown={(e) => startDrag(e, 'move', { type: 'placement', id: p.irisId })}>
            <title>Klik om deze iris te kiezen, sleep om hem te verplaatsen</title>
          </circle>
        )
      })}
      {comp.texts.map((t) => {
        const box = textBox(comp, t)
        const [x, y] = toScreen(box.x, box.y)
        const pad = 6
        return (
          <rect key={t.id} className="co-hit" x={x - pad} y={y - pad} width={box.width * view.scale + 2 * pad} height={Math.max(24, box.height * view.scale) + 2 * pad} rx={4} onPointerDown={(e) => startDrag(e, 'move', { type: 'text', id: t.id })}>
            <title>Klik om deze tekst te kiezen, sleep om hem te verplaatsen</title>
          </rect>
        )
      })}
      {guides.v.map((x) => {
        const sx = toScreen(x, 0)[0]
        return <line key={`v${x}`} className="co-guide" x1={sx} y1={gy0} x2={sx} y2={gy1} />
      })}
      {guides.h.map((y) => {
        const sy = toScreen(0, y)[1]
        return <line key={`h${y}`} className="co-guide" x1={gx0} y1={sy} x2={gx1} y2={sy} />
      })}
      {selectedUi}
    </svg>
  )
}
