import { describe, expect, it } from 'vitest'
import { defaultGeometry } from '../core/store'
import { ADJUSTMENT_DEFS } from '../core/types'
import type { Raster } from '../core/types'
import {
  EVEN_TEX, analyzeIris, autoAdjustments, backgroundImageRect, evenLightField, finishRing, irisRegion, linearToOklab, measureNoise,
  oklabToLinear, packStops, rasterizeEvenField, ringLightColors, sampleIris, toneCurve, whiteBalanceGains,
} from './develop'
import { rectCovers, rectIntersect } from './glutil'
import { convertPixels, fromHalf, toHalf } from './half'

describe('half floats', () => {
  it('rondt heen en terug binnen de precisie van een half-float', () => {
    for (const v of [0, 1, 0.5, 0.18, 1 / 65535, 0.00003, 0.9999, 2.5, 1e-7]) {
      const back = fromHalf(toHalf(v))
      expect(Math.abs(back - v)).toBeLessThanOrEqual(Math.max(v * 2 ** -11, 2 ** -25))
    }
    expect(fromHalf(toHalf(1))).toBe(1)
    expect(toHalf(0)).toBe(0)
  })

  it('zet sRGB om naar lineair en laat alpha lineair', () => {
    const src = new Uint16Array([65535, 0, 32768, 32768])
    const out = new Uint16Array(4)
    convertPixels(src, 0, 1, out)
    expect(fromHalf(out[0])).toBe(1)
    expect(fromHalf(out[1])).toBe(0)
    expect(fromHalf(out[2])).toBeCloseTo(0.2140, 3)
    expect(fromHalf(out[3])).toBeCloseTo(0.5, 3)
  })
})

describe('whiteBalanceGains', () => {
  it('is neutraal bij 0 en houdt de helderheid gelijk', () => {
    expect(whiteBalanceGains(0, 0)).toEqual([1, 1, 1])
    const [r, g, b] = whiteBalanceGains(60, -30)
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(1, 6)
    expect(r).toBeGreaterThan(b)
  })
  it('maakt warmer naar rechts en minder groen bij tint naar rechts', () => {
    const warm = whiteBalanceGains(100, 0)
    expect(warm[0]).toBeGreaterThan(warm[2])
    const tint = whiteBalanceGains(0, 100)
    expect(tint[1]).toBeLessThan(tint[0])
  })
})

describe('irisRegion', () => {
  it('omvat de hele (gedraaide) ellips en blijft binnen de foto', () => {
    const r = irisRegion({ cx: 2000, cy: 1400, rx: 600, ry: 300, rotation: Math.PI / 2 }, 4272, 2848)
    expect(r.x).toBeLessThanOrEqual(1700)
    expect(r.x + r.w).toBeGreaterThanOrEqual(2300)
    expect(r.y).toBeLessThanOrEqual(800)
    expect(r.y + r.h).toBeGreaterThanOrEqual(2000)
    expect(rectCovers({ x: 0, y: 0, w: 4272, h: 2848 }, r)).toBe(true)
  })
  it('geeft de hele foto als de iris bijna beeldvullend is', () => {
    expect(irisRegion({ cx: 500, cy: 500, rx: 480, ry: 480, rotation: 0 }, 1000, 1000)).toEqual({ x: 0, y: 0, w: 1000, h: 1000 })
  })
})

describe('rect', () => {
  it('doorsnede en bedekking', () => {
    expect(rectIntersect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 8, w: 10, h: 10 })).toEqual({ x: 5, y: 8, w: 5, h: 2 })
    expect(rectIntersect({ x: 0, y: 0, w: 4, h: 4 }, { x: 5, y: 5, w: 2, h: 2 }).w).toBe(0)
    expect(rectCovers(null, { x: 0, y: 0, w: 1, h: 1 })).toBe(false)
  })
})

describe('finishRing', () => {
  it('vult hoeken zonder iris op vanuit de buren', () => {
    const raw = new Float32Array(256 * 4)
    for (let i = 0; i < 256; i++) {
      const visible = i < 100 || i >= 140
      raw.set(visible ? [0.2, 0.4, 0.6, 1] : [0, 0, 0, 0], i * 4)
    }
    const { ring, avg } = finishRing(raw)
    expect(ring[120 * 4]).toBeCloseTo(0.2, 5)
    expect(ring[120 * 4 + 2]).toBeCloseTo(0.6, 5)
    expect(avg[1]).toBeCloseTo(0.4, 5)
  })
  it('geeft grijs als er nergens iris is', () => {
    const { avg } = finishRing(new Float32Array(256 * 4))
    expect(avg).toEqual([0.25, 0.25, 0.25])
  })
})

describe('packStops', () => {
  it('sorteert de stops op positie', () => {
    const { data, count } = packStops([
      { pos: 1, color: '#000000' },
      { pos: 0, color: '#ff0000' },
    ])
    expect(count).toBe(2)
    expect(Array.from(data.slice(0, 4))).toEqual([1, 0, 0, 0])
    expect(data[7]).toBe(1)
  })
})

describe('backgroundImageRect', () => {
  it('cover vult het doek, contain past erbinnen', () => {
    const cover = backgroundImageRect('cover', 200, 100, 1000, 1000)
    expect(cover).toEqual({ x: -500, y: 0, w: 2000, h: 1000 })
    const contain = backgroundImageRect('contain', 200, 100, 1000, 1000)
    expect(contain).toEqual({ x: 0, y: 250, w: 1000, h: 500 })
  })
})

/** Kunstmatige iris: `value(x, y, r, hoek)` geeft de sRGB-waarde 0..1 per kanaal. */
function makeIris(value: (x: number, y: number, r: number, ang: number) => [number, number, number], size = 400) {
  const data = new Uint16Array(size * size * 4)
  const c = size / 2
  const R = size * 0.4
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = value(x, y, Math.hypot(x - c, y - c) / R, Math.atan2(y - c, x - c))
      const o = (y * size + x) * 4
      for (let k = 0; k < 3; k++) data[o + k] = Math.round(Math.min(1, Math.max(0, v[k])) * 65535)
      data[o + 3] = 65535
    }
  }
  const raster: Raster = { width: size, height: size, data }
  const geometry = defaultGeometry({ width: size, height: size })
  geometry.iris = { cx: c, cy: c, rx: R, ry: R, rotation: 0 }
  geometry.pupil = { cx: c, cy: c, rx: R * 0.3, ry: R * 0.3, rotation: 0 }
  return { raster, geometry }
}
/** Vaste "willekeur" per pixel. */
const rnd = (x: number, y: number) => {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return v - Math.floor(v) - 0.5
}
const fibres = (ang: number) => 0.06 * Math.sin(ang * 40)

describe('evenLightField', () => {
  it('vindt de schaduw aan een kant en laat het verloop van binnen naar buiten staan', () => {
    // Van binnen naar buiten donkerder (natuurlijk), en de bovenkant in de schaduw.
    const { raster, geometry } = makeIris((_x, y, r, ang) => {
      const shade = y < 150 ? 0.55 : 1
      const v = (0.6 - 0.25 * r + fibres(ang)) * shade
      return [v, v, v]
    })
    const s = sampleIris(raster, geometry)
    const f = evenLightField(s)
    expect(f.spread).toBeGreaterThan(0.5)
    const at = (ang: number, r: number) => f.gain[Math.floor(((ang / (2 * Math.PI) + 1) % 1) * s.nA) * s.nR + Math.floor(((r - s.r0) / (s.r1 - s.r0)) * s.nR)]
    // Boven (y omlaag, dus hoek -90 graden) wordt opgehaald, onder vrijwel niet.
    expect(at(-Math.PI / 2, 0.8)).toBeGreaterThan(0.8)
    expect(Math.abs(at(Math.PI / 2, 0.8))).toBeLessThan(0.25)
    // Onderaan is binnen en buiten even weinig gecorrigeerd: het radiale verloop blijft.
    expect(Math.abs(at(Math.PI / 2, 0.5) - at(Math.PI / 2, 0.85))).toBeLessThan(0.2)
  })
  it('doet niets bij een gelijkmatig belichte iris', () => {
    const { raster, geometry } = makeIris((_x, _y, r, ang) => {
      const v = 0.6 - 0.25 * r + fibres(ang)
      return [v, v, v]
    })
    const f = evenLightField(sampleIris(raster, geometry))
    expect(f.spread).toBeLessThan(0.15)
    expect(autoAdjustments(raster, geometry).evenLight).toBe(0)
  })
  it('levert een raster dat de shader kan gebruiken', () => {
    const { raster, geometry } = makeIris((x) => (x < 200 ? [0.3, 0.3, 0.3] : [0.5, 0.5, 0.5]))
    const s = sampleIris(raster, geometry)
    const tex = rasterizeEvenField(s, evenLightField(s))
    expect(tex.length).toBe(EVEN_TEX * EVEN_TEX)
    // Links (donker) een positieve versterking, rechts een negatieve.
    expect(tex[(EVEN_TEX / 2) * EVEN_TEX + 12]).toBeGreaterThan(0.2)
    expect(tex[(EVEN_TEX / 2) * EVEN_TEX + EVEN_TEX - 12]).toBeLessThan(-0.2)
    expect(tex.every((v) => Number.isFinite(v))).toBe(true)
  })
})

describe('toneCurve', () => {
  it('loopt altijd op, blijft onder wit en laat het midden bij contrast 0 met rust', () => {
    for (const contrast of [-50, 0, 35, 100]) {
      let prev = -1
      for (let y = 0; y <= 6; y += 0.01) {
        const t = toneCurve(y, contrast)
        expect(t).toBeGreaterThanOrEqual(prev)
        expect(t).toBeLessThanOrEqual(1)
        prev = t
      }
    }
    expect(toneCurve(0.3, 0)).toBeCloseTo(0.3, 6)
    expect(toneCurve(0, 40)).toBe(0)
  })
  it('maakt donker donkerder en licht lichter bij meer contrast', () => {
    expect(toneCurve(0.02, 40)).toBeLessThan(0.02)
    expect(toneCurve(0.5, 40)).toBeGreaterThan(0.5)
  })
})

describe('kleur', () => {
  it('Oklab heen en terug', () => {
    for (const c of [[0.2, 0.4, 0.6], [1, 1, 1], [0.05, 0.01, 0.3]]) {
      const back = oklabToLinear(...linearToOklab(c[0], c[1], c[2]))
      for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(c[k], 5)
    }
    expect(Math.hypot(...linearToOklab(0.3, 0.3, 0.3).slice(1))).toBeLessThan(1e-4)
  })
  it('maakt van een grijzige ring gekleurd licht met dezelfde tint', () => {
    const ring = new Float32Array(8 * 4)
    for (let i = 0; i < 8; i++) ring.set([0.2, 0.21, 0.24, 1], i * 4)
    const out = ringLightColors(ring)
    expect(out.ring[2]).toBeGreaterThan(out.ring[0] * 1.2)
    expect(out.avg[2]).toBeGreaterThan(out.avg[0])
    expect(Math.max(...out.avg)).toBeLessThanOrEqual(1)
  })
})

describe('autoAdjustments', () => {
  const grey = (level: number): Raster => {
    const data = new Uint16Array(200 * 200 * 4).fill(Math.round(level * 65535))
    return { width: 200, height: 200, data }
  }
  const geometry = defaultGeometry({ width: 200, height: 200 })

  it('maakt een donkere iris lichter, een lichte donkerder en laat een goede met rust', () => {
    expect(autoAdjustments(grey(0.25), geometry).exposure).toBeGreaterThan(0.5)
    expect(Math.abs(autoAdjustments(grey(0.42), geometry).exposure)).toBeLessThan(0.3)
    expect(autoAdjustments(grey(0.9), geometry).exposure).toBeLessThan(0)
  })
  it('haalt meer ruis weg vanaf ISO 800', () => {
    const low = autoAdjustments(undefined, geometry, 100).denoise
    const iso800 = autoAdjustments(undefined, geometry, 800).denoise
    const iso1600 = autoAdjustments(undefined, geometry, 1600).denoise
    expect(iso800).toBeGreaterThan(low)
    expect(iso1600).toBeGreaterThan(iso800)
    // Ook met een foto erbij telt de ISO-waarde mee.
    expect(autoAdjustments(grey(0.4), geometry, 1600).denoise).toBeGreaterThanOrEqual(iso1600)
  })
  it('belicht een donkerbruine en een lichtblauwe iris allebei goed', () => {
    const brown = makeIris((_x, _y, _r, ang) => [0.3 + fibres(ang), 0.17 + 0.6 * fibres(ang), 0.07])
    const blue = makeIris((_x, _y, _r, ang) => [0.6 + fibres(ang), 0.72 + fibres(ang), 0.85 + fibres(ang)])
    const a = analyzeIris(brown.raster, brown.geometry)
    const b = analyzeIris(blue.raster, blue.geometry)
    expect(a.adjustments.exposure).toBeGreaterThan(0.8)
    expect(b.adjustments.exposure).toBeLessThan(0)
    // Na belichting komt het midden van beide irissen ongeveer even licht uit.
    const midA = a.analysis!.p50 * 2 ** a.adjustments.exposure
    const midB = b.analysis!.p50 * 2 ** b.adjustments.exposure
    expect(midA).toBeGreaterThan(0.1)
    expect(midA).toBeLessThan(0.26)
    expect(midB).toBeGreaterThan(0.1)
    expect(midB).toBeLessThan(0.26)
  })
  it('geeft een fletse iris meer kleur dan een felle', () => {
    const dull = makeIris((_x, _y, _r, ang) => [0.4 + fibres(ang), 0.41 + fibres(ang), 0.44 + fibres(ang)])
    const vivid = makeIris((_x, _y, _r, ang) => [0.7 + fibres(ang), 0.4 + fibres(ang), 0.1])
    const d = autoAdjustments(dull.raster, dull.geometry)
    const v = autoAdjustments(vivid.raster, vivid.geometry)
    expect(d.vibrance + d.saturation).toBeGreaterThan(v.vibrance + v.saturation + 15)
  })
  it('verscherpt minder en ontruist meer bij een korrelige foto', () => {
    const base = (ang: number) => 0.42 + fibres(ang)
    const clean = makeIris((_x, _y, _r, ang) => [base(ang), base(ang), base(ang)])
    const noisy = makeIris((x, y, _r, ang) => {
      const v = base(ang) + 0.09 * rnd(x, y)
      return [v, v, v]
    })
    expect(measureNoise(noisy.raster, noisy.geometry).noise).toBeGreaterThan(measureNoise(clean.raster, clean.geometry).noise * 3)
    const c = autoAdjustments(clean.raster, clean.geometry)
    const n = autoAdjustments(noisy.raster, noisy.geometry)
    expect(n.sharpen).toBeLessThan(c.sharpen)
    expect(n.denoise).toBeGreaterThan(c.denoise + 15)
  })
  it('geeft altijd geldige waarden binnen het bereik van de regelaars', () => {
    const odd = makeIris(() => [0, 0, 0])
    for (const a of [autoAdjustments(odd.raster, odd.geometry), autoAdjustments(grey(1), geometry), autoAdjustments(undefined, geometry)]) {
      for (const d of ADJUSTMENT_DEFS) {
        expect(Number.isFinite(a[d.key])).toBe(true)
        expect(a[d.key]).toBeGreaterThanOrEqual(d.min)
        expect(a[d.key]).toBeLessThanOrEqual(d.max)
      }
    }
  })
})
