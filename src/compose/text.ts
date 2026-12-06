// Tekstlagen: lettertypen en de afmetingen van een tekst op het doek.
import { COMP_SHORT_SIDE, compSceneSize } from '../core/geometry'
import type { Composition, Id, TextLayer } from '../core/types'

/** Lettertypen die op elke Windows-computer staan. `value` is de font-family. */
export const TEXT_FONTS: { value: string; label: string }[] = [
  { value: 'Georgia', label: 'Georgia (klassiek, met schreef)' },
  { value: 'Cambria', label: 'Cambria (rustig, met schreef)' },
  { value: 'Constantia', label: 'Constantia (sierlijk, met schreef)' },
  { value: 'Palatino Linotype', label: 'Palatino (elegant)' },
  { value: 'Times New Roman', label: 'Times New Roman (krant)' },
  { value: 'Segoe UI', label: 'Segoe UI (strak, modern)' },
  { value: 'Calibri', label: 'Calibri (zacht, modern)' },
  { value: 'Candara', label: 'Candara (vriendelijk)' },
  { value: 'Bahnschrift', label: 'Bahnschrift (zakelijk)' },
  { value: 'Gabriola', label: 'Gabriola (sierletter)' },
  { value: 'Segoe Script', label: 'Segoe Script (handschrift)' },
  { value: 'Impact', label: 'Impact (vet en smal)' },
]

export const DEFAULT_TEXT_FONT = 'Georgia'

export function createTextLayer(id: Id, text = 'Uw tekst'): TextLayer {
  return { id, text, font: DEFAULT_TEXT_FONT, size: 0.045, color: '#ffffff', x: 0.5, y: 0.92, align: 'center', opacity: 1, letterSpacing: 0.05 }
}

export interface TextBox {
  /** Linkerbovenhoek en afmetingen in scene-eenheden (korte zijde = 1000). */
  x: number
  y: number
  width: number
  height: number
  /** Lettergrootte in scene-eenheden. */
  fontSize: number
}

let measureCtx: CanvasRenderingContext2D | null | undefined

/** Breedte van een tekst bij lettergrootte 1, zonder letterafstand. */
function unitWidth(text: string, font: string): number {
  if (measureCtx === undefined) {
    measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  }
  if (!measureCtx) return [...text].length * 0.55
  measureCtx.font = `100px "${font}", sans-serif`
  return measureCtx.measureText(text).width / 100
}

/**
 * Het vak dat een tekst op het doek inneemt.
 * Aannames (de weergave moet hetzelfde doen): de letterhoogte is size x korte
 * zijde, letterafstand is een fractie van de letterhoogte, (x, y) is het
 * ankerpunt: horizontaal volgens `align`, verticaal het midden van de regel.
 */
export function textBox(comp: Pick<Composition, 'widthCm' | 'heightCm'>, t: TextLayer): TextBox {
  const scene = compSceneSize(comp)
  const fontSize = t.size * COMP_SHORT_SIDE
  const chars = [...t.text].length
  const width = Math.max(fontSize * 0.5, (unitWidth(t.text || ' ', t.font) + Math.max(0, chars - 1) * t.letterSpacing) * fontSize)
  const height = fontSize * 1.25
  const ax = t.x * scene.width
  const x = t.align === 'left' ? ax : t.align === 'right' ? ax - width : ax - width / 2
  return { x, y: t.y * scene.height - height / 2, width, height, fontSize }
}
