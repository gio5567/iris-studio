// Hulpmiddelen om het herstellen op ECHTE foto's te beoordelen (testdata/real):
// JPEG laden als Raster, en uitsnedes voor/na wegschrijven om ze te bekijken.
// Alleen voor tests en onderzoek; draait onder bun/vitest, niet in de browser.

import jpeg from 'jpeg-js'
import type { Ellipse, Raster } from '../core/types'
import type { EyeGeometry, RegionMask } from './inpaint'

interface Fs {
  existsSync(p: string): boolean
  readFileSync(p: string): Uint8Array
  writeFileSync(p: string, d: Uint8Array | string): void
  mkdirSync(p: string, o: { recursive: boolean }): void
}

// Niet statisch importeren: de app-typecheck kent geen Node-modules.
const fsName: string = 'node:fs'
const osName: string = 'node:os'
export const fs: Fs = await import(/* @vite-ignore */ fsName)
const os: { tmpdir(): string } = await import(/* @vite-ignore */ osName)
const env: Record<string, string | undefined> = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env

export const REAL_DIR = 'testdata/real'
export const OUT_DIR = env.IRIS_HEAL_OUT ?? `${os.tmpdir().replace(/\\/g, '/')}/iris-heal`

export interface RealTruth {
  width: number
  height: number
  iris: { cx: number; cy: number; r: number }
  pupil: { cx: number; cy: number; r: number }
  reflecties: { cx: number; cy: number; r: number; kleur: string }[]
}

export function haveRealPhotos(): boolean {
  return fs.existsSync(`${REAL_DIR}/truth.json`)
}

export function loadTruth(): Record<string, RealTruth> {
  const all = JSON.parse(new TextDecoder().decode(fs.readFileSync(`${REAL_DIR}/truth.json`)))
  delete all._uitleg
  return all
}

function circle(c: { cx: number; cy: number; r: number }): Ellipse {
  return { cx: c.cx, cy: c.cy, rx: c.r, ry: c.r, rotation: 0 }
}

export function truthGeometry(t: RealTruth): EyeGeometry {
  return { iris: circle(t.iris), pupil: circle(t.pupil) }
}

export function loadJpeg(path: string): Raster {
  const img = jpeg.decode(fs.readFileSync(path), { useTArray: true, maxMemoryUsageInMB: 2048, formatAsRGBA: true })
  const n = img.width * img.height * 4
  const data = new Uint16Array(n)
  for (let i = 0; i < n; i++) data[i] = img.data[i] * 257
  return { width: img.width, height: img.height, data }
}

export interface CropRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Schrijf een uitsnede als JPEG. `scale` < 1 verkleint (blokgemiddelde), zodat
 * ook te zien is hoe het er op normale kijkgrootte uitziet. Met `outline`
 * wordt de rand van dat masker in rood getekend.
 */
export function saveCrop(img: Raster, rect: CropRect, path: string, scale = 1, outline?: RegionMask): void {
  const x0 = Math.max(0, Math.round(rect.x))
  const y0 = Math.max(0, Math.round(rect.y))
  const x1 = Math.min(img.width, Math.round(rect.x + rect.width))
  const y1 = Math.min(img.height, Math.round(rect.y + rect.height))
  const k = Math.max(1, Math.round(1 / scale))
  const w = Math.floor((x1 - x0) / k)
  const h = Math.floor((y1 - y0) / k)
  const out = new Uint8Array(w * h * 4)
  const inMask = (x: number, y: number): boolean => {
    if (!outline) return false
    const mx = x - outline.x
    const my = y - outline.y
    return mx >= 0 && my >= 0 && mx < outline.width && my < outline.height && outline.data[my * outline.width + mx] > 127
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0
      let g = 0
      let b = 0
      let edge = false
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const px = x0 + x * k + dx
          const py = y0 + y * k + dy
          const i = (py * img.width + px) * 4
          r += img.data[i]
          g += img.data[i + 1]
          b += img.data[i + 2]
          if (outline && inMask(px, py) && !(inMask(px - 2, py) && inMask(px + 2, py) && inMask(px, py - 2) && inMask(px, py + 2))) edge = true
        }
      }
      const o = (y * w + x) * 4
      const q = 1 / (k * k * 257)
      out[o] = edge ? 255 : Math.round(r * q)
      out[o + 1] = edge ? 0 : Math.round(g * q)
      out[o + 2] = edge ? 0 : Math.round(b * q)
      out[o + 3] = 255
    }
  }
  const dir = path.slice(0, path.lastIndexOf('/'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path, jpeg.encode({ data: out, width: w, height: h }, 93).data)
}
