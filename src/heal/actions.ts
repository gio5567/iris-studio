// De herstelacties van de app: reflecties zoeken en weghalen, een geverfde
// plek herstellen, en herstel ongedaan maken. Het rekenwerk gebeurt in een
// worker; lukt dat niet, dan rekent de app zelf (met een korte pauze vooraf
// zodat de voortgangsbalk zichtbaar wordt).

import { assets } from '../core/assets'
import { getActiveIris, newId, showError, useStore, withBusy } from '../core/store'
import type { BrushStroke, HealPatch, IrisItem, Raster } from '../core/types'
import type { HealRequest, HealResponse } from './heal.worker'
import type { ExcludeMask, HealResult } from './inpaint'
import { cropWithPatches, rasterizeStroke, runHealJob, type HealJob, type HealJobResult, type Rect } from './job'

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

let worker: Worker | null | undefined
let nextRequest = 1
const pending = new Map<number, { resolve: (r: HealJobResult) => void; reject: (e: Error) => void }>()

function failAll(message: string) {
  for (const p of pending.values()) p.reject(new Error(message))
  pending.clear()
  worker?.terminate()
  worker = null
}

function getWorker(): Worker | null {
  if (worker !== undefined) return worker
  if (typeof Worker === 'undefined') {
    worker = null
    return null
  }
  try {
    const w = new Worker(new URL('./heal.worker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (e: MessageEvent<HealResponse>) => {
      const p = pending.get(e.data.id)
      if (!p) return
      pending.delete(e.data.id)
      if ('error' in e.data) p.reject(new Error(e.data.error))
      else p.resolve(e.data.result)
    }
    w.onerror = (e) => {
      e.preventDefault()
      failAll('De worker voor het herstellen is gestopt.')
    }
    worker = w
  } catch {
    worker = null
  }
  return worker
}

/**
 * Voer een hersteltaak uit. `makeJob` wordt opnieuw aangeroepen als de worker
 * uitvalt, omdat de pixels dan al zijn overgedragen.
 */
async function runHeal(makeJob: () => HealJob): Promise<HealJobResult> {
  const w = getWorker()
  if (w) {
    try {
      return await new Promise<HealJobResult>((resolve, reject) => {
        const id = nextRequest++
        const job = makeJob()
        pending.set(id, { resolve, reject })
        const request: HealRequest = { id, job }
        const transfer: Transferable[] = [job.crop.data.buffer as ArrayBuffer]
        if (job.mask) transfer.push(job.mask.data.buffer as ArrayBuffer)
        if (job.exclude) transfer.push(job.exclude.data.buffer as ArrayBuffer)
        w.postMessage(request, transfer)
      })
    } catch (e) {
      console.warn('Herstellen in de worker mislukt, de app rekent nu zelf.', e)
    }
  }
  await new Promise((r) => setTimeout(r, 30))
  return runHealJob(makeJob())
}

// ---------------------------------------------------------------------------
// Hulpfuncties
// ---------------------------------------------------------------------------

function existingPatches(iris: IrisItem): HealResult[] {
  const out: HealResult[] = []
  for (const p of iris.healPatches) {
    const raster = assets.getRaster(p.assetId)
    if (raster) out.push({ x: p.x, y: p.y, raster })
  }
  return out
}

function clampRect(x0: number, y0: number, x1: number, y1: number, photo: Raster): Rect | null {
  const ax = Math.max(0, Math.floor(x0))
  const ay = Math.max(0, Math.floor(y0))
  const bx = Math.min(photo.width - 1, Math.ceil(x1))
  const by = Math.min(photo.height - 1, Math.ceil(y1))
  if (bx <= ax || by <= ay) return null
  return { x: ax, y: ay, width: bx - ax + 1, height: by - ay + 1 }
}

/**
 * Het masker van stap 2 (ooglid en wimpers, automatisch plus met de hand
 * geverfd) als gebied dat niet als voorbeeld mag dienen. Altijd een kopie.
 */
function buildExclude(iris: IrisItem, photo: Raster): ExcludeMask | undefined {
  const g = iris.geometry
  const auto = g.autoMaskId ? assets.getMask(g.autoMaskId) : undefined
  if (!auto && !g.maskStrokes.length) return undefined
  let width: number
  let height: number
  let scale: number
  let data: Uint8Array
  if (auto) {
    width = auto.width
    height = auto.height
    scale = photo.width / auto.width
    data = auto.data.slice()
  } else {
    scale = Math.max(1, Math.ceil(Math.max(photo.width, photo.height) / 1024))
    width = Math.ceil(photo.width / scale)
    height = Math.ceil(photo.height / scale)
    data = new Uint8Array(width * height)
  }
  for (const stroke of g.maskStrokes) paintStroke(data, width, height, scale, stroke)
  return { x: 0, y: 0, width, height, scale, data }
}

function paintStroke(data: Uint8Array, width: number, height: number, scale: number, stroke: BrushStroke) {
  const value = stroke.mode === 'add' ? 255 : 0
  const r = Math.max(0.5, stroke.size / 2 / scale)
  const pts = stroke.points
  const count = pts.length >> 1
  for (let k = 0; k < Math.max(1, count - 1); k++) {
    const ax = pts[k * 2] / scale
    const ay = pts[k * 2 + 1] / scale
    const bx = count > 1 ? pts[k * 2 + 2] / scale : ax
    const by = count > 1 ? pts[k * 2 + 3] / scale : ay
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r))
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + r))
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r))
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + r))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let t = len2 > 0 ? ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const qx = ax + dx * t - x - 0.5
        const qy = ay + dy * t - y - 0.5
        if (qx * qx + qy * qy <= r * r) data[y * width + x] = value
      }
    }
  }
}

/** Zet de herstelstukjes in assets en in het project: een stap voor ongedaan maken. */
function addPatches(irisId: string, results: HealResult[]) {
  if (!results.length) return
  const group = newId('heal')
  const patches: HealPatch[] = results.map((r, i) => {
    const assetId = `${group}_${i}`
    assets.putRaster(assetId, r.raster)
    return { assetId, x: r.x, y: r.y, width: r.raster.width, height: r.raster.height }
  })
  useStore.getState().update((p) => {
    const iris = p.irises.find((i) => i.id === irisId)
    if (iris) iris.healPatches.push(...patches)
  })
}

/** Alles voor de laatste underscore: de stukjes van een herstelbeurt delen dit. */
function groupOf(assetId: string): string {
  const i = assetId.lastIndexOf('_')
  return i > 0 ? assetId.slice(0, i) : assetId
}

function context(): { iris: IrisItem; photo: Raster } | null {
  const iris = getActiveIris(useStore.getState())
  if (!iris) return null
  const photo = assets.getRaster(iris.photoId)
  if (!photo) {
    showError('De foto van deze iris is niet meer geladen. Open de foto opnieuw in stap 1.')
    return null
  }
  return { iris, photo }
}

// ---------------------------------------------------------------------------
// Acties
// ---------------------------------------------------------------------------

/**
 * Zoek de reflecties in de actieve iris en haal ze weg.
 * Geeft het aantal herstelde plekken terug (0 = niets gevonden), of -1 bij een fout.
 */
export async function healReflectionsAuto(): Promise<number> {
  const ctx = context()
  if (!ctx) return -1
  const { iris, photo } = ctx
  const e = iris.geometry.iris
  const r = Math.max(e.rx, e.ry) * 1.15 + 48
  const rect = clampRect(e.cx - r, e.cy - r, e.cx + r, e.cy + r, photo)
  if (!rect) return 0
  try {
    return await withBusy('Reflecties zoeken en weghalen…', async () => {
      const result = await runHeal(() => ({
        crop: cropWithPatches(photo, existingPatches(iris), rect),
        offsetX: rect.x,
        offsetY: rect.y,
        geometry: { iris: iris.geometry.iris, pupil: iris.geometry.pupil },
        exclude: buildExclude(iris, photo),
      }))
      addPatches(iris.id, result.patches)
      return result.patches.length
    })
  } catch (err) {
    console.error(err)
    showError('Het weghalen van de reflecties is niet gelukt. Probeer het nog eens, of gebruik het herstelpenseel.')
    return -1
  }
}

/**
 * Herstel het gebied onder een penseelstreek (x0, y0, x1, y1, ... in fotopixels).
 * Geeft het aantal herstelde plekken terug, of -1 bij een fout.
 */
export async function healStroke(points: number[], size: number): Promise<number> {
  const ctx = context()
  if (!ctx) return -1
  const { iris, photo } = ctx
  const mask = rasterizeStroke(points, size, photo)
  if (!mask) return 0
  // Ruim om de streek heen: het herstel haalt zijn voorbeeld uit de omgeving.
  const R = (iris.geometry.iris.rx + iris.geometry.iris.ry) / 2
  const pad = Math.max(mask.width, mask.height) * 1.2 + R * 0.2 + 64
  const rect = clampRect(mask.x - pad, mask.y - pad, mask.x + mask.width + pad, mask.y + mask.height + pad, photo)
  if (!rect) return 0
  try {
    return await withBusy('De plek wordt hersteld…', async () => {
      const result = await runHeal(() => ({
        crop: cropWithPatches(photo, existingPatches(iris), rect),
        offsetX: rect.x,
        offsetY: rect.y,
        geometry: { iris: iris.geometry.iris, pupil: iris.geometry.pupil },
        mask: { ...mask, data: mask.data.slice() },
        exclude: buildExclude(iris, photo),
      }))
      addPatches(iris.id, result.patches)
      return result.patches.length
    })
  } catch (err) {
    console.error(err)
    showError('Het herstellen van deze plek is niet gelukt. Probeer het nog eens met een kleinere streek.')
    return -1
  }
}

/** Haal de laatste herstelbeurt weg (alle plekken die daarbij in een keer zijn hersteld). */
export function undoLastHeal() {
  const iris = getActiveIris(useStore.getState())
  if (!iris || !iris.healPatches.length) return
  const group = groupOf(iris.healPatches[iris.healPatches.length - 1].assetId)
  const irisId = iris.id
  useStore.getState().update((p) => {
    const target = p.irises.find((i) => i.id === irisId)
    if (target) target.healPatches = target.healPatches.filter((h) => groupOf(h.assetId) !== group)
  })
}

/** Haal alle herstel van de actieve iris weg. */
export function clearHeals() {
  const iris = getActiveIris(useStore.getState())
  if (!iris || !iris.healPatches.length) return
  const irisId = iris.id
  useStore.getState().update((p) => {
    const target = p.irises.find((i) => i.id === irisId)
    if (target) target.healPatches = []
  })
}
