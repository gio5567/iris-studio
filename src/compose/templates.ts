// Sjablonen: vaste indelingen voor de irissen op het doek.
//
// Alles wordt uitgerekend in "korte zijden": de korte zijde van het doek is 1,
// de lange zijde is >= 1. Placement.size is de diameter in die eenheid.
import type { Composition, Id, Placement, TemplateId } from '../core/types'

export interface TemplateInfo {
  id: TemplateId
  label: string
  description: string
  /** Aantal irissen dat het sjabloon gebruikt; [min, max]. */
  irisCount: [number, number]
}

export const TEMPLATES: TemplateInfo[] = [
  { id: 'single', label: 'Een iris', description: 'Een iris groot in het midden.', irisCount: [1, 1] },
  { id: 'duo', label: 'Twee naast elkaar', description: 'Twee irissen even groot naast elkaar, of onder elkaar op een staand formaat.', irisCount: [2, 2] },
  { id: 'duo-merge', label: 'Twee in elkaar', description: 'Twee irissen die over elkaar schuiven en zacht in elkaar overlopen.', irisCount: [2, 2] },
  { id: 'trio', label: 'Drie irissen', description: 'Drie irissen: op een rij, of in een driehoek op een vierkant formaat.', irisCount: [3, 3] },
  { id: 'grid', label: 'Raster', description: 'Drie tot zes irissen netjes in rijen.', irisCount: [3, 6] },
  { id: 'free', label: 'Vrij', description: 'Niets verschuiven: u zet de irissen zelf neer.', irisCount: [0, 12] },
]

export function getTemplate(id: TemplateId): TemplateInfo {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0]
}

/** Vrije rand rond de indeling, als fractie van de korte zijde. Laat ruimte voor effecten. */
const MARGIN = 0.08
/** Ruimte tussen twee irissen als fractie van de diameter. */
const GAP = 0.12
/** Zo ver schuiven twee samengevoegde irissen over elkaar, als fractie van de diameter. */
const MERGE_OVERLAP = 0.36
/** Breedte van de zachte overgang bij samenvoegen, in irisstralen. */
export const MERGE_SOFTNESS = 0.3

/** Een plek voor een iris, in korte zijden vanaf de linkerbovenhoek. */
export interface Slot {
  x: number
  y: number
  size: number
  /** Richting (in doekrichting, radialen, y omlaag) waarin de iris zacht wordt afgesneden. */
  clipAngle?: number
  /** Afstand van het midden tot de snijlijn, in irisstralen. */
  clipOffset?: number
}

function sceneOf(comp: Pick<Composition, 'widthCm' | 'heightCm'>) {
  const short = Math.max(1e-6, Math.min(comp.widthCm, comp.heightCm))
  return { w: comp.widthCm / short, h: comp.heightCm / short }
}

/** n irissen op een rij (horizontal) of in een kolom, gecentreerd. */
function line(n: number, w: number, h: number, horizontal: boolean, cap = 1): Slot[] {
  const along = (horizontal ? w : h) - 2 * MARGIN
  const across = (horizontal ? h : w) - 2 * MARGIN
  const d = Math.min(along / (n + (n - 1) * GAP), across * cap)
  const pitch = d * (1 + GAP)
  const out: Slot[] = []
  for (let i = 0; i < n; i++) {
    const offset = (i - (n - 1) / 2) * pitch
    out.push(horizontal ? { x: w / 2 + offset, y: h / 2, size: d } : { x: w / 2, y: h / 2 + offset, size: d })
  }
  return out
}

function singleSlots(w: number, h: number): Slot[] {
  // Niet beeldvullend: rond een enkele iris hoort ruimte voor gloed of stralen.
  return [{ x: w / 2, y: h / 2, size: 0.52 }]
}

function mergeSlots(w: number, h: number): Slot[] {
  const horizontal = w >= h
  const along = (horizontal ? w : h) - 2 * MARGIN
  const across = (horizontal ? h : w) - 2 * MARGIN
  const d = Math.min(along / (2 - MERGE_OVERLAP), across * 0.86)
  const dist = d * (1 - MERGE_OVERLAP)
  // De snijlijn ligt precies halverwege de twee middelpunten.
  const clipOffset = dist / d
  if (horizontal) {
    return [
      { x: w / 2 - dist / 2, y: h / 2, size: d, clipAngle: 0, clipOffset },
      { x: w / 2 + dist / 2, y: h / 2, size: d, clipAngle: Math.PI, clipOffset },
    ]
  }
  return [
    { x: w / 2, y: h / 2 - dist / 2, size: d, clipAngle: Math.PI / 2, clipOffset },
    { x: w / 2, y: h / 2 + dist / 2, size: d, clipAngle: -Math.PI / 2, clipOffset },
  ]
}

function triangleSlots(w: number, h: number): Slot[] {
  // Gelijkzijdige driehoek: een boven, twee onder.
  const s = 1 + GAP // zijde in diameters
  const boxW = s + 1
  const boxH = (s * Math.sqrt(3)) / 2 + 1
  const d = Math.min((w - 2 * MARGIN) / boxW, (h - 2 * MARGIN) / boxH)
  const top = h / 2 - (boxH * d) / 2 + d / 2
  const bottom = top + (s * d * Math.sqrt(3)) / 2
  return [
    { x: w / 2, y: top, size: d },
    { x: w / 2 - (s * d) / 2, y: bottom, size: d },
    { x: w / 2 + (s * d) / 2, y: bottom, size: d },
  ]
}

function trioSlots(w: number, h: number): Slot[] {
  const row = line(3, w, h, w >= h)
  const tri = triangleSlots(w, h)
  // Kies de indeling waarin de irissen het grootst worden.
  return tri[0].size > row[0].size * 1.05 ? tri : row
}

function gridSlots(n: number, w: number, h: number): Slot[] {
  let best: { cols: number; rows: number; d: number } | null = null
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    const d = Math.min((w - 2 * MARGIN) / (cols + (cols - 1) * GAP), (h - 2 * MARGIN) / (rows + (rows - 1) * GAP))
    // Bij gelijke grootte: liefst volle rijen.
    const full = n % cols === 0 ? 1e-6 : 0
    if (!best || d + full > best.d + (n % best.cols === 0 ? 1e-6 : 0)) best = { cols, rows, d }
  }
  const { cols, rows, d } = best!
  const pitch = d * (1 + GAP)
  const out: Slot[] = []
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols)
    const inRow = row === rows - 1 ? n - row * cols : cols
    const col = i - row * cols
    out.push({
      x: w / 2 + (col - (inRow - 1) / 2) * pitch,
      y: h / 2 + (row - (rows - 1) / 2) * pitch,
      size: d,
    })
  }
  return out
}

/**
 * De plekken van een sjabloon voor `count` irissen op een doek van w x h
 * (in korte zijden). Ook gebruikt voor de schematische plaatjes in de app.
 */
export function templateSlots(template: TemplateId, count: number, w: number, h: number): Slot[] {
  const n = Math.max(0, Math.floor(count))
  if (n === 0 || template === 'free') return []
  const horizontal = w >= h
  switch (template) {
    case 'single':
      return singleSlots(w, h)
    case 'duo':
      return n === 1 ? singleSlots(w, h) : line(2, w, h, horizontal, 0.9)
    case 'duo-merge':
      return n === 1 ? singleSlots(w, h) : mergeSlots(w, h)
    case 'trio':
      return n === 1 ? singleSlots(w, h) : n === 2 ? line(2, w, h, horizontal, 0.9) : trioSlots(w, h)
    case 'grid':
      return n === 1 ? singleSlots(w, h) : gridSlots(Math.min(n, 6), w, h)
  }
}

/**
 * Zet de irissen op het doek volgens een sjabloon. Geeft de nieuwe compositie
 * terug (achtergrond, effecten en teksten blijven behouden).
 *
 * - Er worden hoogstens zoveel irissen geplaatst als het sjabloon aankan, in
 *   de volgorde van `irisIds`. Zijn er minder irissen dan het sjabloon vraagt,
 *   dan worden de aanwezige irissen netjes gecentreerd.
 * - Draaiing, dekking en mengwijze van een iris die al op het doek stond,
 *   blijven behouden.
 * - 'free' verandert alleen de naam van het sjabloon.
 */
export function applyTemplate(comp: Composition, template: TemplateId, irisIds: Id[]): Composition {
  if (template === 'free') return { ...comp, template }
  const info = getTemplate(template)
  const ids = [...new Set(irisIds)].slice(0, info.irisCount[1])
  const { w, h } = sceneOf(comp)
  const slots = templateSlots(template, ids.length, w, h)
  const placements: Placement[] = slots.map((slot, i) => {
    const irisId = ids[i]
    const old = comp.placements.find((p) => p.irisId === irisId)
    const rotation = old?.rotation ?? 0
    const placement: Placement = {
      irisId,
      x: slot.x / w,
      y: slot.y / h,
      size: slot.size,
      rotation,
      opacity: old?.opacity ?? 1,
      blend: old?.blend ?? 'normal',
    }
    if (slot.clipAngle !== undefined && slot.clipOffset !== undefined) {
      // De afsnijding staat in het eigen stelsel van de iris: trek de draaiing eraf.
      placement.clip = { angle: slot.clipAngle - rotation, offset: slot.clipOffset, softness: old?.clip?.softness ?? MERGE_SOFTNESS }
    }
    return placement
  })
  return { ...comp, template, placements }
}
