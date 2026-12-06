// Hulpjes voor tests en debugbeelden met echte foto's (alleen Node/bun, niet
// in de app zelf): JPEG's uit testdata/real inlezen als Raster en een
// controlebeeld met de gevonden ellipsen en het masker wegschrijven.

import { readFileSync, writeFileSync } from 'node:fs'
import jpeg from 'jpeg-js'
import type { Ellipse, Mask, Raster } from '../core/types'

export interface RealTruth {
  width: number
  height: number
  iris: { cx: number; cy: number; r: number }
  pupil: { cx: number; cy: number; r: number }
  /** Rand van het ooglid waar het over de iris valt: punten van links naar rechts. */
  oogleden?: { boven?: [number, number][]; onder?: [number, number][] }
}

/** Hoogte van een ooglidlijn bij x (recht doorgetrokken buiten de punten). */
export function lidLineY(line: [number, number][], x: number): number {
  let k = 0
  while (k < line.length - 2 && x > line[k + 1][0]) k++
  const [xa, ya] = line[k]
  const [xb, yb] = line[k + 1]
  return ya + ((x - xa) / (xb - xa)) * (yb - ya)
}

export const REAL_DIR = new URL('../../testdata/real/', import.meta.url)

export function loadTruth(): Record<string, RealTruth> {
  const all = JSON.parse(readFileSync(new URL('truth.json', REAL_DIR), 'utf8')) as Record<string, unknown>
  const out: Record<string, RealTruth> = {}
  for (const [k, v] of Object.entries(all)) if (k.endsWith('.jpg')) out[k] = v as RealTruth
  return out
}

/** JPEG (8 bit) naar het Raster van het project: RGBA, 16 bit, x257. */
export function loadJpegRaster(file: string | URL): Raster {
  const img = jpeg.decode(readFileSync(file), { useTArray: true, maxMemoryUsageInMB: 2048, formatAsRGBA: true })
  const data = new Uint16Array(img.width * img.height * 4)
  for (let i = 0; i < data.length; i++) data[i] = img.data[i] * 257
  return { width: img.width, height: img.height, data }
}

export const loadReal = (name: string): Raster => loadJpegRaster(new URL(name, REAL_DIR))

/**
 * Schrijf een verkleind controlebeeld: masker als rode waas, gevonden iris en
 * pupil in groen, (optioneel) de handmatig gemeten cirkels in geel.
 */
export function writeDebugJpeg(file: string, raster: Raster, d: { iris: Ellipse; pupil: Ellipse; occlusion?: Mask }, truth?: RealTruth, size = 1000): void {
  const f = Math.max(1, Math.ceil(Math.max(raster.width, raster.height) / size))
  const w = Math.floor(raster.width / f)
  const h = Math.floor(raster.height / f)
  const out = new Uint8Array(w * h * 4)
  const m = d.occlusion
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y * f + (f >> 1)) * raster.width + x * f + (f >> 1)) * 4
      let r = raster.data[s] >> 8
      let g = raster.data[s + 1] >> 8
      let b = raster.data[s + 2] >> 8
      if (m) {
        const mx = Math.min(m.width - 1, Math.floor(((x + 0.5) / w) * m.width))
        const my = Math.min(m.height - 1, Math.floor(((y + 0.5) / h) * m.height))
        const a = (m.data[my * m.width + mx] / 255) * 0.55
        r = r * (1 - a) + 255 * a
        g = g * (1 - a)
        b = b * (1 - a)
      }
      out.set([r, g, b, 255], (y * w + x) * 4)
    }
  }
  const draw = (e: Ellipse, col: [number, number, number]) => {
    const n = 2000
    for (let k = 0; k < n; k++) {
      const t = (k / n) * Math.PI * 2
      const lx = Math.cos(t) * e.rx
      const ly = Math.sin(t) * e.ry
      const px = e.cx + lx * Math.cos(e.rotation) - ly * Math.sin(e.rotation)
      const py = e.cy + lx * Math.sin(e.rotation) + ly * Math.cos(e.rotation)
      for (let o = 0; o < 2; o++) {
        const x = Math.round(px / f) + o
        const y = Math.round(py / f)
        if (x >= 0 && y >= 0 && x < w && y < h) out.set([col[0], col[1], col[2], 255], (y * w + x) * 4)
      }
    }
  }
  if (truth) {
    draw({ cx: truth.iris.cx, cy: truth.iris.cy, rx: truth.iris.r, ry: truth.iris.r, rotation: 0 }, [255, 230, 0])
    draw({ cx: truth.pupil.cx, cy: truth.pupil.cy, rx: truth.pupil.r, ry: truth.pupil.r, rotation: 0 }, [255, 230, 0])
  }
  draw(d.iris, [0, 255, 60])
  draw(d.pupil, [0, 255, 60])
  writeFileSync(file, jpeg.encode({ data: out, width: w, height: h }, 85).data)
}
