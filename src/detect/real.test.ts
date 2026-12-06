// Detectie op echte foto's (testdata/real), met de hand gemeten cirkels als
// waarheid. De meting is ongeveer 2% van de irisstraal nauwkeurig, en de
// overgang van iris naar oogwit is bij echte ogen zelf al enkele procenten
// breed; vandaar ruimere grenzen dan bij de kunstmatige ogen.

import { describe, expect, test } from 'vitest'
import type { Mask, Raster } from '../core/types'
import { detectIrisSync, LOW_CONFIDENCE, type IrisDetection } from './index'
import { existsSync } from 'node:fs'
import { lidLineY, loadReal, loadTruth, REAL_DIR, type RealTruth } from './realPhotos'

// Foto's die er niet zijn (ze staan niet in versiebeheer) slaan we over.
const truth = Object.fromEntries(Object.entries(loadTruth()).filter(([name]) => existsSync(new URL(name, REAL_DIR))))
const have = (name: string) => name in truth
const cache = new Map<string, Raster>()
const photo = (name: string): Raster => {
  if (!cache.has(name)) cache.set(name, loadReal(name))
  return cache.get(name)!
}

function errors(d: IrisDetection, t: RealTruth) {
  const R = t.iris.r
  return {
    irisCentre: Math.hypot(d.iris.cx - t.iris.cx, d.iris.cy - t.iris.cy) / R,
    irisRadius: Math.max(Math.abs(d.iris.rx - R), Math.abs(d.iris.ry - R)) / R,
    pupilCentre: Math.hypot(d.pupil.cx - t.pupil.cx, d.pupil.cy - t.pupil.cy) / R,
    pupilRadius: Math.max(Math.abs(d.pupil.rx - t.pupil.r), Math.abs(d.pupil.ry - t.pupil.r)) / R,
  }
}

function crop(r: Raster, x0: number, y0: number, w: number, h: number): Raster {
  const data = new Uint16Array(w * h * 4)
  for (let y = 0; y < h; y++) data.set(r.data.subarray(((y + y0) * r.width + x0) * 4, ((y + y0) * r.width + x0 + w) * 4), y * w * 4)
  return { width: w, height: h, data }
}

/**
 * Deel van de (echte) iris buiten de pupil dat onder het masker valt, apart
 * voor pixels waar `occluded` waar is en de rest.
 */
function maskCoverage(m: Mask, r: Raster, t: RealTruth, occluded: (x: number, y: number) => boolean) {
  let occ = 0
  let occHit = 0
  let clear = 0
  let clearHit = 0
  for (let y = 0; y < r.height; y += 4) {
    for (let x = 0; x < r.width; x += 4) {
      if (Math.hypot(x - t.iris.cx, y - t.iris.cy) > 0.95 * t.iris.r) continue
      if (Math.hypot(x - t.pupil.cx, y - t.pupil.cy) < 1.1 * t.pupil.r) continue
      const mx = Math.min(m.width - 1, Math.floor(((x + 0.5) / r.width) * m.width))
      const my = Math.min(m.height - 1, Math.floor(((y + 0.5) / r.height) * m.height))
      const hit = m.data[my * m.width + mx] > 127 ? 1 : 0
      if (occluded(x, y)) {
        occ++
        occHit += hit
      } else {
        clear++
        clearHit += hit
      }
    }
  }
  return { occluded: occ ? occHit / occ : 1, clear: clear ? clearHit / clear : 0 }
}

/**
 * Laat het echte bovenooglid van bruin.jpg (huid en wimpers) `shift` pixels
 * zakken, zodat het over de iris valt. Geeft ook de lijn waarboven het beeld
 * nu ooglid is.
 */
function lowerUpperLid(r: Raster, shift: number): { raster: Raster; lidY: (x: number) => number } {
  const lidY = (x: number) => {
    const u = Math.max(0, (1000 - x) / 1000)
    return 205 + 110 * u * u + shift
  }
  const data = r.data.slice()
  for (let x = 0; x < r.width; x++) {
    const end = Math.min(r.height, Math.ceil(lidY(x)))
    for (let y = 0; y < end; y++) {
      const s = (Math.max(0, y - shift) * r.width + x) * 4
      const d = (y * r.width + x) * 4
      data[d] = r.data[s]
      data[d + 1] = r.data[s + 1]
      data[d + 2] = r.data[s + 2]
    }
  }
  return { raster: { ...r, data }, lidY }
}

describe('detectIris op echte foto\'s', () => {
  for (const name of Object.keys(truth)) {
    test(`vindt iris en pupil: ${name}`, () => {
      const t = truth[name]
      const r = photo(name)
      expect([r.width, r.height]).toEqual([t.width, t.height])
      const d = detectIrisSync(r)
      const e = errors(d, t)
      expect(e.irisCentre).toBeLessThan(0.04)
      expect(e.irisRadius).toBeLessThan(0.05)
      expect(e.pupilCentre).toBeLessThan(0.05)
      expect(e.pupilRadius).toBeLessThan(0.05)
      expect(d.confidence).toBeGreaterThan(0.6)
    }, 60000)

    test(`masker laat de vrije iris met rust: ${name}`, () => {
      // Vrij is alles wat duidelijk (2,5% van de irisstraal) aan de iriskant
      // van de overgetrokken ooglidranden ligt; zonder oogleden de hele iris.
      const t = truth[name]
      const r = photo(name)
      const d = detectIrisSync(r)
      const tol = 0.025 * t.iris.r
      const nearLid = (x: number, y: number) =>
        (t.oogleden?.boven !== undefined && y < lidLineY(t.oogleden.boven, x) + tol) || (t.oogleden?.onder !== undefined && y > lidLineY(t.oogleden.onder, x) - tol)
      const cover = maskCoverage(d.occlusion!, r, t, nearLid)
      console.log(`${name}: ${(cover.clear * 100).toFixed(1)}% van de vrije iris onder het masker`)
      expect(cover.clear).toBeLessThan(t.oogleden ? 0.03 : 0.02)
    }, 60000)
  }

  // Echte oogleden over de iris. Huid is alles wat duidelijk (2,5% van de
  // irisstraal) voorbij de overgetrokken ooglidrand ligt.
  const lidCover = (name: string, which: 'boven' | 'onder') => {
    const t = truth[name]
    const r = photo(name)
    const d = detectIrisSync(r)
    const line = t.oogleden![which]!
    const tol = 0.025 * t.iris.r
    const cover = maskCoverage(d.occlusion!, r, t, (x, y) => (which === 'boven' ? y < lidLineY(line, x) - tol : y > lidLineY(line, x) + tol)).occluded
    console.log(`${name}, ooglid ${which}: ${(cover * 100).toFixed(1)}% van de huid onder het masker`)
    return cover
  }

  test.skipIf(!have('groen.jpg'))('groen: boven- en onderooglid (donkerrood in de schaduw, en bleek) worden afgedekt', () => {
    expect(lidCover('groen.jpg', 'boven')).toBeGreaterThan(0.85)
    expect(lidCover('groen.jpg', 'onder')).toBeGreaterThan(0.85)
  }, 60000)

  test.skipIf(!have('blauw.jpg'))('blauw: het bovenooglid met wimpers wordt afgedekt', () => {
    expect(lidCover('blauw.jpg', 'boven')).toBeGreaterThan(0.85)
    // Bekende zwakte, niet getest: het reepje onderooglid (ongeveer 6% van de
    // irisstraal hoog, helemaal in de buitenste rand van de cirkel) is hier
    // even licht en kleurloos als het oogwit en wordt niet herkend.
  }, 60000)

  test.skipIf(!have('groen.jpg') || !have('blauw.jpg'))('de rand van het masker is een gladde boog', () => {
    // Langs elke kolom precies een overgang per ooglid, en de hoogte daarvan
    // verloopt vloeiend: geen rafels, geen losse vlekken.
    for (const name of ['groen.jpg', 'blauw.jpg']) {
      const m = detectIrisSync(photo(name)).occlusion!
      const cy = Math.round(((truth[name].iris.cy + 0.5) / truth[name].height) * m.height)
      const top: number[] = []
      for (let x = 0; x < m.width; x++) {
        let flips = 0
        let edge = -1
        for (let y = 1; y <= cy; y++) {
          if (m.data[y * m.width + x] > 127 !== m.data[(y - 1) * m.width + x] > 127) {
            flips++
            edge = y
          }
        }
        expect(flips).toBeLessThanOrEqual(1)
        top.push(edge)
      }
      for (let x = 2; x < m.width; x++) {
        if (top[x] < 0 || top[x - 1] < 0 || top[x - 2] < 0) continue
        expect(Math.abs(top[x] - 2 * top[x - 1] + top[x - 2])).toBeLessThanOrEqual(1)
      }
    }
  }, 60000)

  test.skipIf(!have('bruin.jpg'))('bruine iris: de krans rond de pupil wordt niet voor de buitenrand aangezien', () => {
    // De fout van de eerste versie: iris r = 363 rond (1085, 978) in plaats van r = 678.
    const d = detectIrisSync(photo('bruin.jpg'))
    expect((d.iris.rx + d.iris.ry) / 2).toBeGreaterThan(600)
  }, 60000)

  test('buitenrand buiten beeld: lage zekerheid in plaats van een cirkel in de iris', () => {
    // Uitsnede met alleen pupil en binnenste iris: er is geen oogwit te zien,
    // dus wat er ook gevonden wordt, de gebruiker moet het controleren.
    const d = detectIrisSync(crop(photo('bruin.jpg'), 560, 560, 860, 860))
    expect(d.confidence).toBeLessThan(LOW_CONFIDENCE - 0.1)
  }, 60000)

  test('alleen huid in beeld: lage zekerheid', () => {
    const d = detectIrisSync(crop(photo('bruin.jpg'), 0, 1650, 2048, 398))
    expect(d.confidence).toBeLessThan(LOW_CONFIDENCE - 0.1)
  }, 60000)

  test('echt ooglid over de iris: masker dekt het ooglid, de iris blijft gevonden', () => {
    const t = truth['bruin.jpg']
    const { raster, lidY } = lowerUpperLid(photo('bruin.jpg'), 450)
    const d = detectIrisSync(raster)
    const cover = maskCoverage(d.occlusion!, raster, t, (x, y) => y < lidY(x) - 15)
    expect(cover.occluded).toBeGreaterThan(0.9)
    const below = maskCoverage(d.occlusion!, raster, t, (x, y) => y < lidY(x) + 15)
    expect(below.clear).toBeLessThan(0.03)
    // Met ruim een derde van de iris bedekt is de cirkel minder nauwkeurig.
    const e = errors(d, t)
    expect(e.irisCentre).toBeLessThan(0.09)
    expect(e.irisRadius).toBeLessThan(0.05)
    expect(e.pupilCentre).toBeLessThan(0.05)
    expect(e.pupilRadius).toBeLessThan(0.05)
  }, 60000)

  test('een foto van 12 megapixel kost ruim minder dan 2 seconden', () => {
    // bruin.jpg opgeblazen tot het formaat van de Canon 450D (4272 x 2848),
    // met de iris ongeveer 2300 pixels breed.
    const src = photo('bruin.jpg')
    const W = 4272
    const H = 2848
    const k = 1.7
    const data = new Uint16Array(W * H * 4)
    for (let y = 0; y < H; y++) {
      const sy = Math.min(src.height - 1, Math.max(0, Math.round((y - H / 2) / k + 972)))
      for (let x = 0; x < W; x++) {
        const sx = Math.min(src.width - 1, Math.max(0, Math.round((x - W / 2) / k + 990)))
        const s = (sy * src.width + sx) * 4
        const o = (y * W + x) * 4
        data[o] = src.data[s]
        data[o + 1] = src.data[s + 1]
        data[o + 2] = src.data[s + 2]
        data[o + 3] = 65535
      }
    }
    const big: Raster = { width: W, height: H, data }
    detectIrisSync(big) // opwarmen
    const t0 = performance.now()
    const d = detectIrisSync(big)
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(2000)
    expect(Math.hypot(d.iris.cx - W / 2, d.iris.cy - H / 2)).toBeLessThan(0.04 * 678 * k)
    expect(Math.abs((d.iris.rx + d.iris.ry) / 2 - 678 * k)).toBeLessThan(0.05 * 678 * k)
    console.log(`detectie 12 MP: ${ms.toFixed(0)} ms`)
  }, 60000)
})
