// Rekenwerk rond het printformaat: hoeveel beeldpunten heeft de afdruk, en is
// de foto van een iris scherp genoeg voor het gekozen formaat?

import { cmToPx, ellipseRadius } from '../core/geometry'
import { DEVELOPED_MARGIN } from '../core/types'
import type { Composition, IrisItem, Placement, Project } from '../core/types'

type Size = Pick<Composition, 'widthCm' | 'heightCm'>

/** Onder deze waarde wordt een afdruk zichtbaar onscherp. */
export const MIN_SHARP_DPI = 150
/** Vanaf deze waarde is een afdruk ook van dichtbij haarscherp. */
export const FINE_DPI = 240
/** Grootste zijde waarnaar een iris wordt vergroot. */
export const MAX_UPSCALE_SIDE = 8192

/** Afmetingen van het bestand in beeldpunten. */
export function exportPixelSize(comp: Size, dpi: number): { widthPx: number; heightPx: number } {
  return { widthPx: Math.max(1, cmToPx(comp.widthCm, dpi)), heightPx: Math.max(1, cmToPx(comp.heightCm, dpi)) }
}

/** Middellijn van de iris op de afdruk, in cm. */
export function printedIrisDiameterCm(comp: Size, placement: Pick<Placement, 'size'>): number {
  return placement.size * Math.min(comp.widthCm, comp.heightCm)
}

/** Middellijn van de iris in de foto, in beeldpunten (2 x de gemiddelde straal). */
export function sourceIrisDiameterPx(iris: Pick<IrisItem, 'geometry'>): number {
  return 2 * ellipseRadius(iris.geometry.iris)
}

/**
 * De werkelijke scherpte van een iris op de afdruk, in beeldpunten van de
 * foto per inch: (2 x gemiddelde irisstraal) / (middellijn op de afdruk in inch).
 */
export function irisPrintDpi(iris: Pick<IrisItem, 'geometry'>, comp: Size, placement: Pick<Placement, 'size'>): number {
  const inches = printedIrisDiameterCm(comp, placement) / 2.54
  return inches > 0 ? sourceIrisDiameterPx(iris) / inches : Infinity
}

export type Sharpness = 'fine' | 'good' | 'low'

export function sharpnessOf(dpi: number): Sharpness {
  return dpi >= FINE_DPI ? 'fine' : dpi >= MIN_SHARP_DPI ? 'good' : 'low'
}

/** Zijde van de "ontwikkelde iris" op de eigen resolutie van de foto. */
export function nativeDevelopedSize(iris: Pick<IrisItem, 'geometry'>): number {
  return Math.round(2 * DEVELOPED_MARGIN * ellipseRadius(iris.geometry.iris))
}

/** Zijde van de "ontwikkelde iris" die nodig is om hem op de afdruk beeldpunt voor beeldpunt te vullen. */
export function neededDevelopedSize(comp: Size, placement: Pick<Placement, 'size'>, dpi: number): number {
  const { widthPx, heightPx } = exportPixelSize(comp, dpi)
  return Math.ceil(placement.size * Math.min(widthPx, heightPx) * DEVELOPED_MARGIN)
}

export interface IrisPrintInfo {
  irisId: string
  name: string
  /** Middellijn op de afdruk in cm (de grootste, als de iris vaker op het doek staat). */
  diameterCm: number
  /** Scherpte zonder vergroten. */
  dpi: number
  sharpness: Sharpness
  nativeSize: number
  neededSize: number
  /** true als de iris voor dit formaat vergroot moet worden om het bestand te vullen. */
  needsUpscale: boolean
}

/** Overzicht per iris die op het doek staat. */
export function irisPrintInfos(project: Pick<Project, 'irises' | 'composition'>, exportDpi: number): IrisPrintInfo[] {
  const comp = project.composition
  const out: IrisPrintInfo[] = []
  for (const iris of project.irises) {
    const placements = comp.placements.filter((p) => p.irisId === iris.id)
    if (!placements.length) continue
    // De grootste plaatsing bepaalt wat er nodig is.
    const largest = placements.reduce((a, b) => (b.size > a.size ? b : a))
    const dpi = irisPrintDpi(iris, comp, largest)
    const nativeSize = nativeDevelopedSize(iris)
    const neededSize = Math.min(MAX_UPSCALE_SIDE, neededDevelopedSize(comp, largest, exportDpi))
    out.push({
      irisId: iris.id,
      name: iris.name,
      diameterCm: printedIrisDiameterCm(comp, largest),
      dpi,
      sharpness: sharpnessOf(dpi),
      nativeSize,
      neededSize,
      needsUpscale: neededSize > nativeSize,
    })
  }
  return out
}

/** Een getal met een komma, zoals in het Nederlands gebruikelijk. */
export function formatNumber(v: number, decimals = 0): string {
  const s = v.toFixed(decimals)
  return (decimals > 0 ? s.replace(/\.?0+$/, '') : s).replace('.', ',')
}

/** Kleinste en grootste zijde die als eigen printformaat mag worden ingevuld. */
export const MIN_PRINT_CM = 5
export const MAX_PRINT_CM = 120

/** Lees een afmeting in cm zoals iemand die intypt: "29,7", "29.7" of "30 cm". */
export function parseCm(text: string): number | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(?:cm)?\s*$/i.exec(text)
  if (!m) return null
  const v = Number(m[1].replace(',', '.'))
  return Number.isFinite(v) && v >= MIN_PRINT_CM && v <= MAX_PRINT_CM ? Math.round(v * 10) / 10 : null
}
