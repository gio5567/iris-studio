// Automatische iris- en pupildetectie.
//
// De foto wordt eerst verkleind (lange zijde ongeveer 700 pixels); daarop
// draait de detectie van ./core.ts. Het werk is in stukjes geknipt die elk
// maar kort duren; tussen de stukjes krijgt de browser de beurt, zodat het
// scherm niet bevriest. Een 12 MP-foto kost in totaal ruim onder een seconde.

import type { Ellipse, Mask, Raster } from '../core/types'
import { detectCore, type CoreResult, type WorkImage } from './core'

export interface IrisDetection {
  iris: Ellipse
  pupil: Ellipse
  /**
   * Masker van de oogleden die over de iris heen vallen, over de hele
   * foto, eventueel op lagere resolutie. 255 = verborgen.
   */
  occlusion?: Mask
  /** 0..1: hoe zeker de detectie is. Onder 0.4 vraagt de app de gebruiker te controleren. */
  confidence: number
}

/** Onder deze zekerheid vragen we de gebruiker om de cirkels te controleren. */
export const LOW_CONFIDENCE = 0.4

/** Lange zijde van de verkleinde werkkopie, in pixels (ongeveer). */
const WORK_SIZE = 800

const lastResults = new WeakMap<Raster, IrisDetection>()

/**
 * Het resultaat van de laatste detectie op deze foto (zelfde Raster-object),
 * of undefined als er nog niet gezocht is. Bedoeld voor het paneel van stap 2,
 * dat de zekerheid wil tonen zonder opnieuw te zoeken.
 */
export function getLastDetection(raster: Raster | undefined): IrisDetection | undefined {
  return raster ? lastResults.get(raster) : undefined
}

function workFactor(raster: Raster): number {
  return Math.max(1, Math.ceil(Math.max(raster.width, raster.height) / WORK_SIZE))
}

/** Verklein de foto met een geheel getal f door blokken van f x f te middelen. */
function* downsample(raster: Raster, f: number): Generator<void, WorkImage> {
  const w = Math.max(1, Math.floor(raster.width / f))
  const h = Math.max(1, Math.floor(raster.height / f))
  const r = new Float32Array(w * h)
  const g = new Float32Array(w * h)
  const b = new Float32Array(w * h)
  const src = raster.data
  const W = raster.width
  const scale = 1 / (f * f * 65535)
  const acc = new Float64Array(w * 3)
  for (let y = 0; y < h; y++) {
    acc.fill(0)
    for (let yy = 0; yy < f; yy++) {
      let i = ((y * f + yy) * W) * 4
      for (let x = 0; x < w; x++) {
        let sr = 0
        let sg = 0
        let sb = 0
        for (let xx = 0; xx < f; xx++) {
          sr += src[i]
          sg += src[i + 1]
          sb += src[i + 2]
          i += 4
        }
        acc[x * 3] += sr
        acc[x * 3 + 1] += sg
        acc[x * 3 + 2] += sb
      }
    }
    const row = y * w
    for (let x = 0; x < w; x++) {
      r[row + x] = acc[x * 3] * scale
      g[row + x] = acc[x * 3 + 1] * scale
      b[row + x] = acc[x * 3 + 2] * scale
    }
    if ((y & 31) === 31) yield
  }
  return { w, h, r, g, b }
}

function toPhoto(e: Ellipse, f: number): Ellipse {
  return { cx: (e.cx + 0.5) * f - 0.5, cy: (e.cy + 0.5) * f - 0.5, rx: e.rx * f, ry: e.ry * f, rotation: e.rotation }
}

/** De detectie in stukjes: elke `next()` doet een klein deel van het werk. */
export function* detectIrisSteps(raster: Raster): Generator<void, IrisDetection> {
  if (raster.width < 16 || raster.height < 16) throw new Error('De foto is te klein om een iris in te zoeken.')
  const f = workFactor(raster)
  const work = yield* downsample(raster, f)
  yield
  const res: CoreResult = yield* detectCore(work)
  return { iris: toPhoto(res.iris, f), pupil: toPhoto(res.pupil, f), occlusion: res.occlusion, confidence: res.confidence }
}

/** Dezelfde detectie in een keer, zonder pauzes (voor tests en achtergrondwerk). */
export function detectIrisSync(raster: Raster): IrisDetection {
  const gen = detectIrisSteps(raster)
  for (;;) {
    const s = gen.next()
    if (s.done) {
      lastResults.set(raster, s.value)
      return s.value
    }
  }
}

function breathe(): Promise<void> {
  // setTimeout wordt in een achtergrondtabblad afgeknepen; een MessageChannel niet.
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const ch = new MessageChannel()
      ch.port1.onmessage = () => {
        ch.port1.close()
        resolve()
      }
      ch.port2.postMessage(0)
    })
  }
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Spoor de buitenrand van de iris en de pupil op in een macrofoto van een oog. */
export async function detectIris(raster: Raster): Promise<IrisDetection> {
  const gen = detectIrisSteps(raster)
  let last = performance.now()
  for (;;) {
    const s = gen.next()
    if (s.done) {
      lastResults.set(raster, s.value)
      return s.value
    }
    if (performance.now() - last > 12) {
      await breathe()
      last = performance.now()
    }
  }
}
