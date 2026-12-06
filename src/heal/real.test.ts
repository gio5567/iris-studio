// Herstellen op ECHTE foto's (testdata/real). Schrijft uitsnedes voor en na
// naar OUT_DIR (omgevingsvariabele IRIS_HEAL_OUT, anders de tijdelijke map)
// om ze met het oog te beoordelen; de controles hier zijn bewust ruim.
// Zonder testdata/real wordt dit overgeslagen.

import { describe, expect, test } from 'vitest'
import { detectReflections } from './detect'
import { healMask, type RegionMask } from './inpaint'
import { cropWithPatches } from './job'
import { fs, haveRealPhotos, loadJpeg, loadTruth, OUT_DIR, REAL_DIR, saveCrop, truthGeometry } from './realHarness'

function inMask(m: RegionMask, x: number, y: number): boolean {
  const mx = Math.round(x) - m.x
  const my = Math.round(y) - m.y
  return mx >= 0 && my >= 0 && mx < m.width && my < m.height && m.data[my * m.width + mx] > 0
}

/** Gemiddelde helderheid (0..1) in een schijf. */
function meanLuma(img: { width: number; height: number; data: Uint16Array }, cx: number, cy: number, r: number): number {
  let sum = 0
  let n = 0
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(img.height - 1, cy + r); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(img.width - 1, cx + r); x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r * r) continue
      const i = (y * img.width + x) * 4
      sum += (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3
      n++
    }
  }
  return n ? sum / n / 65535 : 0
}

describe.skipIf(!haveRealPhotos())('echte foto\'s', () => {
  const truth = haveRealPhotos() ? loadTruth() : {}

  test('grijsblauw: de blauwe raamreflectie over de pupilrand wordt gevonden en weggehaald', () => {
    const t = truth['grijsblauw.jpg']
    const img = loadJpeg(`${REAL_DIR}/grijsblauw.jpg`)
    const geom = truthGeometry(t)
    const found = detectReflections(img, geom)
    expect(found).not.toBeNull()
    expect(found!.count).toBe(1)
    // Het lichtste deel van de reflectie (met de hand opgezocht).
    expect(inMask(found!.mask, 1840, 850)).toBe(true)
    // Niets op de lichte vlekjes en de kraag elders in de iris.
    expect(inMask(found!.mask, 1100, 1500)).toBe(false)
    const before = meanLuma(img, 1840, 850, 40)
    const patches = healMask(img, geom, found!.mask)
    const healed = cropWithPatches(img, patches, { x: 0, y: 0, width: img.width, height: img.height })
    const after = meanLuma(healed, 1840, 850, 40)
    expect(after).toBeLessThan(before / 3)
    const p = patches[0]
    const rect = { x: p.x - 150, y: p.y - 150, width: p.raster.width + 300, height: p.raster.height + 300 }
    saveCrop(img, rect, `${OUT_DIR}/grijsblauw_voor.jpg`, 1, found!.mask)
    saveCrop(healed, rect, `${OUT_DIR}/grijsblauw_na.jpg`)
    const whole = { x: t.iris.cx - t.iris.r * 1.1, y: t.iris.cy - t.iris.r * 1.1, width: t.iris.r * 2.2, height: t.iris.r * 2.2 }
    saveCrop(healed, whole, `${OUT_DIR}/grijsblauw_heel_na.jpg`, 0.34)
  }, 120_000)

  test('bruin: het raam links en de band met wimperschaduwen bovenaan worden gevonden, het oogwit niet', () => {
    const t = truth['bruin.jpg']
    const img = loadJpeg(`${REAL_DIR}/bruin.jpg`)
    const geom = truthGeometry(t)
    const found = detectReflections(img, geom)
    expect(found).not.toBeNull()
    const m = found!.mask
    expect(inMask(m, 480, 800)).toBe(true) // raam links
    expect(inMask(m, 900, 520)).toBe(true) // band bovenaan, linker ruiten
    expect(inMask(m, 1080, 550)).toBe(true) // band bovenaan, flauwe ruiten rechts
    expect(inMask(m, 1000, 1400)).toBe(false) // gewone iris onderaan
    expect(inMask(m, 1600, 1100)).toBe(false) // schittering op de irisrand rechts (komt van het oogwit)
    const patches = healMask(img, geom, m)
    expect(patches.length).toBe(2)
    const healed = cropWithPatches(img, patches, { x: 0, y: 0, width: img.width, height: img.height })
    expect(meanLuma(healed, 480, 800, 40)).toBeLessThan(meanLuma(img, 480, 800, 40) * 0.7)
    patches.forEach((p, i) => {
      const rect = { x: p.x - 150, y: p.y - 150, width: p.raster.width + 300, height: p.raster.height + 300 }
      saveCrop(img, rect, `${OUT_DIR}/bruin_${i}_voor.jpg`, 1, m)
      saveCrop(healed, rect, `${OUT_DIR}/bruin_${i}_na.jpg`)
    })
    const whole = { x: t.iris.cx - t.iris.r * 1.1, y: t.iris.cy - t.iris.r * 1.1, width: t.iris.r * 2.2, height: t.iris.r * 2.2 }
    saveCrop(healed, whole, `${OUT_DIR}/bruin_heel_na.jpg`, 0.5)
  }, 120_000)

  // Van deze twee foto's staat de plaats van iris en pupil hier (met de hand
  // opgemeten), niet in truth.json.
  const circle = (cx: number, cy: number, r: number) => ({ cx, cy, rx: r, ry: r, rotation: 0 })

  test.skipIf(!fs.existsSync(`${REAL_DIR}/groen.jpg`))('groen: het raam met wimpers linksboven gaat helemaal weg, ook de bleke rand eromheen', () => {
    const img = loadJpeg(`${REAL_DIR}/groen.jpg`)
    const geom = { iris: circle(1608, 940, 867), pupil: circle(1608, 940, 236) }
    const found = detectReflections(img, geom)
    expect(found).not.toBeNull()
    const m = found!.mask
    expect(inMask(m, 1000, 700)).toBe(true) // midden in het raam
    expect(inMask(m, 1080, 985)).toBe(true) // de bleke rand die eerder bleef staan
    expect(inMask(m, 1900, 1300)).toBe(false) // gewone iris rechtsonder
    expect(inMask(m, 1600, 1500)).toBe(false) // gewone iris onderaan
    const t0 = performance.now()
    const patches = healMask(img, geom, m)
    expect(performance.now() - t0).toBeLessThan(12000)
    const healed = cropWithPatches(img, patches, { x: 0, y: 0, width: img.width, height: img.height })
    expect(meanLuma(healed, 1000, 700, 40)).toBeLessThan(meanLuma(img, 1000, 700, 40) * 0.8)
    expect(meanLuma(healed, 1080, 985, 30)).toBeLessThan(meanLuma(img, 1080, 985, 30) * 0.92)
    const rect = { x: 700, y: 250, width: 800, height: 900 }
    saveCrop(img, rect, `${OUT_DIR}/groen_voor.jpg`, 1, m)
    saveCrop(healed, rect, `${OUT_DIR}/groen_na.jpg`)
    const whole = { x: 1608 - 954, y: 940 - 954, width: 1908, height: 1908 }
    saveCrop(healed, whole, `${OUT_DIR}/groen_heel_na.jpg`, 0.5)
  }, 120_000)

  test.skipIf(!fs.existsSync(`${REAL_DIR}/blauw.jpg`))('blauw: de band lucht met wimpers over het bovenste deel wordt als een geheel gevonden en opnieuw opgebouwd', () => {
    const img = loadJpeg(`${REAL_DIR}/blauw.jpg`)
    const geom = { iris: circle(2270, 1762, 832), pupil: circle(2270, 1762, 150) }
    const found = detectReflections(img, geom)
    expect(found).not.toBeNull()
    const m = found!.mask
    expect(inMask(m, 1800, 1500)).toBe(true) // band links van de pupil
    expect(inMask(m, 2600, 1450)).toBe(true) // band rechts van de pupil
    expect(inMask(m, 2000, 2060)).toBe(false) // wit vezelnetwerk onderin: echte iris
    expect(inMask(m, 2270, 2300)).toBe(false) // gewone iris onderaan
    let area = 0
    for (let i = 0; i < m.data.length; i++) if (m.data[i]) area++
    const frac = area / (Math.PI * 832 * 832)
    expect(frac).toBeGreaterThan(0.1)
    expect(frac).toBeLessThan(0.42)
    const t0 = performance.now()
    const patches = healMask(img, geom, m)
    expect(performance.now() - t0).toBeLessThan(12000)
    const healed = cropWithPatches(img, patches, { x: 0, y: 0, width: img.width, height: img.height })
    // De lichtste stukken lucht (met de hand opgezocht) zijn duidelijk donkerder geworden.
    expect(meanLuma(healed, 2000, 1450, 60)).toBeLessThan(meanLuma(img, 2000, 1450, 60) * 0.8)
    expect(meanLuma(healed, 2600, 1450, 60)).toBeLessThan(meanLuma(img, 2600, 1450, 60) * 0.85)
    const rect = { x: 1400, y: 1150, width: 1700, height: 750 }
    saveCrop(img, rect, `${OUT_DIR}/blauw_voor.jpg`, 1, m)
    saveCrop(healed, rect, `${OUT_DIR}/blauw_na.jpg`)
    const whole = { x: 2270 - 915, y: 1762 - 915, width: 1830, height: 1830 }
    saveCrop(healed, whole, `${OUT_DIR}/blauw_heel_na.jpg`, 0.5)
  }, 120_000)
})
