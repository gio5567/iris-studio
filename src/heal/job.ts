// Een hersteltaak: een uitsnede van de foto erin, herstelstukjes eruit.
// Zonder browserfuncties, zodat dit zowel in de worker als direct kan draaien.

import type { Raster } from '../core/types'
import { detectReflections } from './detect'
import { healMask, type ExcludeMask, type EyeGeometry, type HealResult, type RegionMask } from './inpaint'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface HealJob {
  /** Uitsnede van de foto, met eerdere herstelstukjes er al overheen. */
  crop: Raster
  /** Plaats van de uitsnede in de foto. */
  offsetX: number
  offsetY: number
  /** Iris en pupil in fotopixels. */
  geometry: EyeGeometry
  /** Fotopixels; ontbreekt het masker, dan worden de reflecties eerst gezocht. */
  mask?: RegionMask
  /** Fotopixels: ooglid en wimpers, die niet als voorbeeld mogen dienen. */
  exclude?: ExcludeMask
}

export interface HealJobResult {
  /** Herstelstukjes, in fotopixels. */
  patches: HealResult[]
}

export function runHealJob(job: HealJob): HealJobResult {
  const geom: EyeGeometry = {
    iris: { ...job.geometry.iris, cx: job.geometry.iris.cx - job.offsetX, cy: job.geometry.iris.cy - job.offsetY },
    pupil: { ...job.geometry.pupil, cx: job.geometry.pupil.cx - job.offsetX, cy: job.geometry.pupil.cy - job.offsetY },
  }
  const exclude = job.exclude ? { ...job.exclude, x: job.exclude.x - job.offsetX, y: job.exclude.y - job.offsetY } : undefined
  let mask: RegionMask | undefined
  if (job.mask) {
    mask = { ...job.mask, x: job.mask.x - job.offsetX, y: job.mask.y - job.offsetY }
    // Wie met het penseel over een reflectie veegt, wil die hele reflectie
    // kwijt, ook het randje waar de streek net langs ging.
    const found = detectReflections(job.crop, geom)?.mask
    if (found) mask = extendWithTouching(mask, found)
  } else {
    // Bewust zonder het masker van ooglid en wimpers: dat masker neemt soms
    // een lichte reflectie bovenaan de iris mee, en die moet juist gevonden
    // worden. Het zoeken herkent ooglid en oogwit zelf (ze komen van buiten).
    mask = detectReflections(job.crop, geom)?.mask
  }
  if (!mask) return { patches: [] }
  const patches = healMask(job.crop, geom, mask, exclude)
  for (const p of patches) {
    p.x += job.offsetX
    p.y += job.offsetY
  }
  return { patches }
}

/**
 * Breid `mask` uit met de delen van `found` die het masker raken (elk
 * aaneengesloten stuk van `found` telt in zijn geheel mee of helemaal niet).
 */
export function extendWithTouching(mask: RegionMask, found: RegionMask): RegionMask {
  const fw = found.width
  const fh = found.height
  const inMask = (x: number, y: number): boolean => {
    const mx = x - mask.x
    const my = y - mask.y
    return mx >= 0 && my >= 0 && mx < mask.width && my < mask.height && mask.data[my * mask.width + mx] > 0
  }
  // Begin bij de pixels van `found` die onder het masker liggen en loop door
  // tot elk geraakt stuk helemaal is meegenomen.
  const take = new Uint8Array(fw * fh)
  const queue: number[] = []
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const i = y * fw + x
      if (found.data[i] && inMask(x + found.x, y + found.y)) {
        take[i] = 1
        queue.push(i)
      }
    }
  }
  if (!queue.length) return mask
  let x0 = fw
  let y0 = fh
  let x1 = -1
  let y1 = -1
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h]
    const x = i % fw
    const y = (i - x) / fw
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
    if (x > 0 && found.data[i - 1] && !take[i - 1]) { take[i - 1] = 1; queue.push(i - 1) }
    if (x < fw - 1 && found.data[i + 1] && !take[i + 1]) { take[i + 1] = 1; queue.push(i + 1) }
    if (y > 0 && found.data[i - fw] && !take[i - fw]) { take[i - fw] = 1; queue.push(i - fw) }
    if (y < fh - 1 && found.data[i + fw] && !take[i + fw]) { take[i + fw] = 1; queue.push(i + fw) }
  }
  const ax = Math.min(mask.x, found.x + x0)
  const ay = Math.min(mask.y, found.y + y0)
  const bx = Math.max(mask.x + mask.width, found.x + x1 + 1)
  const by = Math.max(mask.y + mask.height, found.y + y1 + 1)
  const width = bx - ax
  const height = by - ay
  const data = new Uint8Array(width * height)
  for (let y = 0; y < mask.height; y++) {
    const o = (y + mask.y - ay) * width + (mask.x - ax)
    for (let x = 0; x < mask.width; x++) if (mask.data[y * mask.width + x]) data[o + x] = 255
  }
  for (let y = y0; y <= y1; y++) {
    const o = (y + found.y - ay) * width + (found.x - ax)
    for (let x = x0; x <= x1; x++) if (take[y * fw + x]) data[o + x] = 255
  }
  return { x: ax, y: ay, width, height, data }
}

/** Snijd een rechthoek uit de foto en leg de bestaande herstelstukjes eroverheen. */
export function cropWithPatches(src: Raster, patches: HealResult[], rect: Rect): Raster {
  const { x, y, width, height } = rect
  const data = new Uint16Array(width * height * 4)
  for (let row = 0; row < height; row++) {
    const o = ((y + row) * src.width + x) * 4
    data.set(src.data.subarray(o, o + width * 4), row * width * 4)
  }
  for (const p of patches) {
    const r = p.raster
    const ax0 = Math.max(x, p.x)
    const ay0 = Math.max(y, p.y)
    const ax1 = Math.min(x + width, p.x + r.width)
    const ay1 = Math.min(y + height, p.y + r.height)
    for (let py = ay0; py < ay1; py++) {
      for (let px = ax0; px < ax1; px++) {
        const si = ((py - p.y) * r.width + (px - p.x)) * 4
        const a = r.data[si + 3]
        if (!a) continue
        const di = ((py - y) * width + (px - x)) * 4
        if (a === 65535) {
          data[di] = r.data[si]
          data[di + 1] = r.data[si + 1]
          data[di + 2] = r.data[si + 2]
        } else {
          const t = a / 65535
          data[di] += (r.data[si] - data[di]) * t
          data[di + 1] += (r.data[si + 1] - data[di + 1]) * t
          data[di + 2] += (r.data[si + 2] - data[di + 2]) * t
        }
      }
    }
  }
  return { width, height, data }
}

/** Zet een penseelstreek (x0, y0, x1, y1, ... in fotopixels) om in een masker. */
export function rasterizeStroke(points: number[], size: number, bounds: { width: number; height: number }): RegionMask | null {
  if (points.length < 2) return null
  const r = Math.max(1, size / 2)
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (let i = 0; i + 1 < points.length; i += 2) {
    x0 = Math.min(x0, points[i])
    x1 = Math.max(x1, points[i])
    y0 = Math.min(y0, points[i + 1])
    y1 = Math.max(y1, points[i + 1])
  }
  const mx0 = Math.max(0, Math.floor(x0 - r))
  const my0 = Math.max(0, Math.floor(y0 - r))
  const mx1 = Math.min(bounds.width - 1, Math.ceil(x1 + r))
  const my1 = Math.min(bounds.height - 1, Math.ceil(y1 + r))
  if (mx1 < mx0 || my1 < my0) return null
  const width = mx1 - mx0 + 1
  const height = my1 - my0 + 1
  const data = new Uint8Array(width * height)
  const r2 = r * r
  const count = points.length >> 1
  for (let k = 0; k < Math.max(1, count - 1); k++) {
    const ax = points[k * 2]
    const ay = points[k * 2 + 1]
    const bx = count > 1 ? points[k * 2 + 2] : ax
    const by = count > 1 ? points[k * 2 + 3] : ay
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const sx0 = Math.max(mx0, Math.floor(Math.min(ax, bx) - r))
    const sx1 = Math.min(mx1, Math.ceil(Math.max(ax, bx) + r))
    const sy0 = Math.max(my0, Math.floor(Math.min(ay, by) - r))
    const sy1 = Math.min(my1, Math.ceil(Math.max(ay, by) + r))
    for (let y = sy0; y <= sy1; y++) {
      for (let x = sx0; x <= sx1; x++) {
        let t = len2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const qx = ax + dx * t - x
        const qy = ay + dy * t - y
        if (qx * qx + qy * qy <= r2) data[(y - my0) * width + (x - mx0)] = 255
      }
    }
  }
  return { x: mx0, y: my0, width, height, data }
}
