// Meetkundige hulpfuncties die door meerdere onderdelen worden gebruikt.

import type { Composition, Ellipse, Placement, ViewTransform } from './types'

/**
 * Het doek in "scene-eenheden": de korte zijde is altijd 1000 eenheden.
 * Zo is de compositie onafhankelijk van de uiteindelijke resolutie.
 */
export const COMP_SHORT_SIDE = 1000

export function compSceneSize(comp: Pick<Composition, 'widthCm' | 'heightCm'>): { width: number; height: number } {
  const short = Math.min(comp.widthCm, comp.heightCm)
  return {
    width: (comp.widthCm / short) * COMP_SHORT_SIDE,
    height: (comp.heightCm / short) * COMP_SHORT_SIDE,
  }
}

/** Middelpunt en straal van een geplaatste iris in scene-eenheden. */
export function placementInScene(comp: Pick<Composition, 'widthCm' | 'heightCm'>, p: Placement) {
  const s = compSceneSize(comp)
  return { cx: p.x * s.width, cy: p.y * s.height, radius: (p.size * COMP_SHORT_SIDE) / 2 }
}

/** Aantal pixels voor een afmeting in cm bij een dpi. */
export function cmToPx(cm: number, dpi: number): number {
  return Math.round((cm / 2.54) * dpi)
}

export function sceneToScreen(v: ViewTransform, x: number, y: number): [number, number] {
  return [x * v.scale + v.tx, y * v.scale + v.ty]
}

export function screenToScene(v: ViewTransform, x: number, y: number): [number, number] {
  return [(x - v.tx) / v.scale, (y - v.ty) / v.scale]
}

/** Transformatie die een scene van w x h passend en gecentreerd in een venster zet. */
export function fitView(sceneW: number, sceneH: number, viewW: number, viewH: number, padding = 32): ViewTransform {
  const scale = Math.max(1e-6, Math.min((viewW - 2 * padding) / sceneW, (viewH - 2 * padding) / sceneH))
  return { scale, tx: (viewW - sceneW * scale) / 2, ty: (viewH - sceneH * scale) / 2 }
}

/** Gemiddelde straal van een ellips. */
export function ellipseRadius(e: Ellipse): number {
  return (e.rx + e.ry) / 2
}

/**
 * Genormaliseerde afstand van een punt tot het midden van een ellips:
 * < 1 binnen, 1 op de rand, > 1 buiten.
 */
export function ellipseDistance(e: Ellipse, x: number, y: number): number {
  const c = Math.cos(-e.rotation)
  const s = Math.sin(-e.rotation)
  const dx = x - e.cx
  const dy = y - e.cy
  const lx = (dx * c - dy * s) / e.rx
  const ly = (dx * s + dy * c) / e.ry
  return Math.hypot(lx, ly)
}

/** Punt op de rand van een ellips bij hoek t (radialen, in het stelsel van de ellips). */
export function ellipsePoint(e: Ellipse, t: number): [number, number] {
  const c = Math.cos(e.rotation)
  const s = Math.sin(e.rotation)
  const x = e.rx * Math.cos(t)
  const y = e.ry * Math.sin(t)
  return [e.cx + x * c - y * s, e.cy + x * s + y * c]
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** '#rrggbb' naar [r, g, b] in 0..1 (sRGB-gecodeerd). */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [0, 0, 0]
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}
