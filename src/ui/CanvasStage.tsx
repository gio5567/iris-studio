// Het werkvenster: een WebGL-canvas met zoomen en verschuiven, en daaroverheen
// de overlay van de actieve stap. Eigendom van de hoofdsessie.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAssetsVersion } from '../core/assets'
import { compSceneSize, fitView } from '../core/geometry'
import { useStore } from '../core/store'
import type { ViewTransform } from '../core/types'
import { createRenderer } from '../render/renderer'
import type { Renderer } from '../render/types'
import { setStageRenderer } from './stageRenderer'
import { getStep } from './steps'

const MIN_ZOOM_FACTOR = 0.2 // ten opzichte van "passend"
const MAX_SCALE = 16

export function CanvasStage() {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<Renderer | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [view, setView] = useState<ViewTransform>({ scale: 1, tx: 0, ty: 0 })
  const [glError, setGlError] = useState<string | null>(null)
  const spaceHeld = useRef(false)

  const project = useStore((s) => s.project)
  const ui = useStore((s) => s.ui)
  const assetsVersion = useAssetsVersion()
  const step = getStep(ui.step)
  const iris = project.irises.find((i) => i.id === ui.activeIrisId)
  const photo = iris && project.photos.find((p) => p.id === iris.photoId)

  const scene = useMemo(() => {
    if (step.mode === 'composition') return compSceneSize(project.composition)
    if (photo) return { width: photo.width, height: photo.height }
    return null
  }, [step.mode, project.composition.widthCm, project.composition.heightCm, photo?.width, photo?.height]) // eslint-disable-line

  // --- renderer ---
  useEffect(() => {
    const canvas = canvasRef.current!
    try {
      rendererRef.current = createRenderer(canvas)
      setStageRenderer(rendererRef.current)
    } catch (e) {
      console.error(e)
      setGlError('Dit programma heeft WebGL2 nodig. Gebruik een recente versie van Chrome of Edge.')
    }
    return () => {
      setStageRenderer(null)
      rendererRef.current?.dispose()
      rendererRef.current = null
    }
  }, [])

  // --- grootte volgen ---
  useLayoutEffect(() => {
    const el = containerRef.current!
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }))
    ro.observe(el)
    setSize({ width: el.clientWidth, height: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // --- passend maken ---
  // In stap 3 (Verbeteren) is alleen de iris te zien: dan de iris groot in beeld
  // zetten in plaats van de hele foto, anders blijft er een klein rondje over.
  const irisEllipse = step.id === 'enhance' ? iris?.geometry.iris : undefined
  const fitTransform = useCallback((): ViewTransform | null => {
    if (!scene || !size.width) return null
    if (irisEllipse) {
      const box = Math.max(irisEllipse.rx, irisEllipse.ry) * 2 * 1.2
      const v = fitView(box, box, size.width, size.height, 24)
      return { scale: v.scale, tx: size.width / 2 - irisEllipse.cx * v.scale, ty: size.height / 2 - irisEllipse.cy * v.scale }
    }
    return fitView(scene.width, scene.height, size.width, size.height, 40)
  }, [scene, size.width, size.height, irisEllipse?.cx, irisEllipse?.cy, irisEllipse?.rx, irisEllipse?.ry]) // eslint-disable-line

  const fit = useCallback(() => {
    const v = fitTransform()
    if (v) setView(v)
  }, [fitTransform])

  useEffect(() => {
    fit()
  }, [ui.fitRequest, step.mode, step.id === 'enhance', photo?.id, scene?.width, scene?.height, size.width > 0]) // eslint-disable-line

  // --- tekenen ---
  useEffect(() => {
    const canvas = canvasRef.current
    const renderer = rendererRef.current
    if (!canvas || !renderer || !size.width || !size.height) return
    const raf = requestAnimationFrame(() => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.round(size.width * dpr)
      const h = Math.round(size.height * dpr)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      try {
        if (step.mode === 'composition') {
          renderer.drawComposition({ project, view, showFrame: true })
        } else if (iris) {
          const cutout = ui.step === 'enhance' ? 'cut' : ui.step === 'cutout' && ui.showMask ? 'overlay' : 'none'
          renderer.drawPhoto({ project, irisId: iris.id, view, applyAdjustments: ui.step !== 'import' && !ui.compare, cutout })
        }
      } catch (e) {
        console.error('Tekenen mislukt', e)
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [project, view, size, step.mode, ui.step, ui.compare, ui.showMask, iris?.id, assetsVersion]) // eslint-disable-line

  // --- zoomen ---
  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      setView((v) => {
        const fitScale = scene ? fitView(scene.width, scene.height, size.width, size.height, 40).scale : 1
        const scale = Math.min(MAX_SCALE, Math.max(fitScale * MIN_ZOOM_FACTOR, v.scale * factor))
        const k = scale / v.scale
        return { scale, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k }
      })
    },
    [scene, size.width, size.height],
  )

  useEffect(() => {
    const el = containerRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  // --- verschuiven ---
  useEffect(() => {
    const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTyping(e.target)) {
        spaceHeld.current = true
        e.preventDefault()
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceHeld.current = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  const pan = useRef<{ x: number; y: number; id: number } | null>(null)
  const startPan = (e: React.PointerEvent) => {
    pan.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
    containerRef.current!.setPointerCapture(e.pointerId)
    e.preventDefault()
  }
  const onPointerDownCapture = (e: React.PointerEvent) => {
    // Middelste knop of spatie: altijd verschuiven, ook boven een overlay.
    if (e.button === 1 || (e.button === 0 && spaceHeld.current)) {
      e.stopPropagation()
      startPan(e)
    }
  }
  const onPointerDown = (e: React.PointerEvent) => {
    // Bereikt de klik het werkvenster zelf (geen overlay-element), dan verschuiven.
    const onStage = e.target === canvasRef.current || e.target === containerRef.current
    if (e.button === 0 && !pan.current && onStage) startPan(e)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = pan.current
    if (!p || p.id !== e.pointerId) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    p.x = e.clientX
    p.y = e.clientY
    setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }))
  }
  const endPan = (e: React.PointerEvent) => {
    if (pan.current?.id === e.pointerId) pan.current = null
  }

  const toScene = useCallback(
    (clientX: number, clientY: number): [number, number] => {
      const r = containerRef.current!.getBoundingClientRect()
      return [(clientX - r.left - view.tx) / view.scale, (clientY - r.top - view.ty) / view.scale]
    },
    [view],
  )

  const Overlay = step.Overlay
  const empty = step.mode === 'photo' && !iris
  const fitScale = fitTransform()?.scale ?? 1
  const zoomPct = Math.round((view.scale / fitScale) * 100)

  return (
    <div
      ref={containerRef}
      className="stage"
      onPointerDownCapture={onPointerDownCapture}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
    >
      <canvas ref={canvasRef} className="stage-canvas" />
      {!empty && !glError && Overlay && size.width > 0 && (
        <div className="stage-overlay">
          <Overlay view={view} width={size.width} height={size.height} toScene={toScene} />
        </div>
      )}
      {empty && !glError && (
        <div className="stage-empty">
          <p className="stage-empty-title">Nog geen foto</p>
          <p>Open een foto in stap 1, of sleep een foto naar dit venster.</p>
        </div>
      )}
      {glError && (
        <div className="stage-empty">
          <p className="stage-empty-title">Het werkvenster kan niet starten</p>
          <p>{glError}</p>
        </div>
      )}
      {!empty && !glError && (
        <div className="zoom-bar" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" title="Uitzoomen" aria-label="Uitzoomen" onClick={() => zoomAt(1 / 1.4, size.width / 2, size.height / 2)}>
            −
          </button>
          <span className="zoom-pct">{zoomPct}%</span>
          <button type="button" title="Inzoomen" aria-label="Inzoomen" onClick={() => zoomAt(1.4, size.width / 2, size.height / 2)}>
            +
          </button>
          <button type="button" className="zoom-fit" title="Het hele beeld in het venster laten passen" onClick={fit}>
            Passend
          </button>
        </div>
      )}
    </div>
  )
}
