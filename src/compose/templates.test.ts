import { describe, expect, it } from 'vitest'
import { defaultComposition } from '../core/store'
import type { Composition, Placement } from '../core/types'
import { applyTemplate, TEMPLATES, templateSlots } from './templates'

const FORMATS: [string, number, number][] = [
  ['vierkant', 30, 30],
  ['staand', 50, 70],
  ['liggend', 70, 50],
  ['smal staand', 60, 90],
  ['breed liggend', 90, 60],
]

function comp(w: number, h: number, placements: Placement[] = []): Composition {
  return { ...defaultComposition(), widthCm: w, heightCm: h, placements }
}

/** Middelpunt en straal in korte zijden. */
function circles(c: Composition) {
  const short = Math.min(c.widthCm, c.heightCm)
  const w = c.widthCm / short
  const h = c.heightCm / short
  return { w, h, list: c.placements.map((p) => ({ x: p.x * w, y: p.y * h, r: p.size / 2 })) }
}

function expectInside(c: Composition) {
  const { w, h, list } = circles(c)
  for (const k of list) {
    expect(k.x - k.r).toBeGreaterThanOrEqual(0.02)
    expect(k.y - k.r).toBeGreaterThanOrEqual(0.02)
    expect(k.x + k.r).toBeLessThanOrEqual(w - 0.02)
    expect(k.y + k.r).toBeLessThanOrEqual(h - 0.02)
  }
}

function expectNoOverlap(c: Composition) {
  const { list } = circles(c)
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const d = Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y)
      expect(d).toBeGreaterThan(list[i].r + list[j].r)
    }
}

function expectCentred(c: Composition) {
  const { w, h, list } = circles(c)
  const minX = Math.min(...list.map((k) => k.x - k.r))
  const maxX = Math.max(...list.map((k) => k.x + k.r))
  const minY = Math.min(...list.map((k) => k.y - k.r))
  const maxY = Math.max(...list.map((k) => k.y + k.r))
  expect((minX + maxX) / 2).toBeCloseTo(w / 2, 6)
  expect((minY + maxY) / 2).toBeCloseTo(h / 2, 6)
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `iris_${i + 1}`)

describe('TEMPLATES', () => {
  it('bevat alle zes sjablonen met tekst', () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(['single', 'duo', 'duo-merge', 'trio', 'grid', 'free'])
    for (const t of TEMPLATES) {
      expect(t.label.length).toBeGreaterThan(2)
      expect(t.description.length).toBeGreaterThan(10)
      expect(t.irisCount[0]).toBeLessThanOrEqual(t.irisCount[1])
    }
  })
})

describe.each(FORMATS)('applyTemplate op %s (%d x %d cm)', (_name, w, h) => {
  it('single: een iris in het midden', () => {
    const c = applyTemplate(comp(w, h), 'single', ids(3))
    expect(c.template).toBe('single')
    expect(c.placements).toHaveLength(1)
    expect(c.placements[0]).toMatchObject({ irisId: 'iris_1', x: 0.5, y: 0.5 })
    expect(c.placements[0].clip).toBeUndefined()
    expectInside(c)
  })

  it('duo: twee even grote irissen zonder overlap, langs de lange zijde', () => {
    const c = applyTemplate(comp(w, h), 'duo', ids(2))
    expect(c.placements).toHaveLength(2)
    expect(c.placements[0].size).toBeCloseTo(c.placements[1].size, 9)
    expectInside(c)
    expectNoOverlap(c)
    expectCentred(c)
    if (w >= h) {
      expect(c.placements[0].y).toBeCloseTo(0.5, 9)
      expect(c.placements[0].x).toBeLessThan(c.placements[1].x)
    } else {
      expect(c.placements[0].x).toBeCloseTo(0.5, 9)
      expect(c.placements[0].y).toBeLessThan(c.placements[1].y)
    }
  })

  it('duo-merge: overlappende irissen met elkaar aanvullende afsnijding', () => {
    const c = applyTemplate(comp(w, h), 'duo-merge', ids(2))
    expect(c.placements).toHaveLength(2)
    expectInside(c)
    expectCentred(c)
    const { list } = circles(c)
    const dist = Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y)
    expect(dist).toBeLessThan(list[0].r + list[1].r) // ze overlappen
    expect(dist).toBeGreaterThan(list[0].r) // maar niet volledig
    const [a, b] = c.placements
    expect(a.clip).toBeDefined()
    expect(b.clip).toBeDefined()
    // Tegenovergestelde richtingen ...
    expect(Math.cos(a.clip!.angle - b.clip!.angle)).toBeCloseTo(-1, 9)
    expect(a.clip!.softness).toBeCloseTo(b.clip!.softness, 9)
    expect(a.clip!.softness).toBeGreaterThan(0)
    // ... en beide snijlijnen vallen samen op het midden tussen de irissen.
    const lineA = { x: list[0].x + Math.cos(a.clip!.angle) * a.clip!.offset * list[0].r, y: list[0].y + Math.sin(a.clip!.angle) * a.clip!.offset * list[0].r }
    const lineB = { x: list[1].x + Math.cos(b.clip!.angle) * b.clip!.offset * list[1].r, y: list[1].y + Math.sin(b.clip!.angle) * b.clip!.offset * list[1].r }
    expect(lineA.x).toBeCloseTo(lineB.x, 9)
    expect(lineA.y).toBeCloseTo(lineB.y, 9)
    expect(lineA.x).toBeCloseTo((list[0].x + list[1].x) / 2, 9)
    expect(lineA.y).toBeCloseTo((list[0].y + list[1].y) / 2, 9)
    // De richting van de eerste iris wijst naar de tweede.
    expect(Math.cos(a.clip!.angle) * (list[1].x - list[0].x) + Math.sin(a.clip!.angle) * (list[1].y - list[0].y)).toBeGreaterThan(0)
  })

  it('trio: drie even grote irissen zonder overlap', () => {
    const c = applyTemplate(comp(w, h), 'trio', ids(3))
    expect(c.placements).toHaveLength(3)
    expect(new Set(c.placements.map((p) => p.size.toFixed(9))).size).toBe(1)
    expectInside(c)
    expectNoOverlap(c)
    expectCentred(c)
  })

  it.each([3, 4, 5, 6])('grid: %d irissen netjes, zonder overlap', (n) => {
    const c = applyTemplate(comp(w, h), 'grid', ids(n))
    expect(c.placements).toHaveLength(n)
    expect(c.placements.map((p) => p.irisId)).toEqual(ids(n))
    expect(new Set(c.placements.map((p) => p.size.toFixed(9))).size).toBe(1)
    expectInside(c)
    expectNoOverlap(c)
    // Rijen liggen op gelijke hoogte en zijn elk gecentreerd.
    const rows = new Map<string, number[]>()
    for (const p of c.placements) rows.set(p.y.toFixed(6), [...(rows.get(p.y.toFixed(6)) ?? []), p.x])
    for (const xs of rows.values()) expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(0.5, 6)
    expect(c.placements[0].size).toBeGreaterThan(0.2)
  })
})

describe('applyTemplate: vorm past zich aan', () => {
  it('trio is een driehoek op vierkant en een rij op liggend', () => {
    const square = applyTemplate(comp(30, 30), 'trio', ids(3))
    expect(new Set(square.placements.map((p) => p.y.toFixed(6))).size).toBe(2)
    const wide = applyTemplate(comp(90, 60), 'trio', ids(3))
    expect(new Set(wide.placements.map((p) => p.y.toFixed(6))).size).toBe(1)
    const tall = applyTemplate(comp(60, 90), 'trio', ids(3))
    expect(new Set(tall.placements.map((p) => p.x.toFixed(6))).size).toBe(1)
  })

  it('grid kiest 2 x 2 op vierkant en 3 kolommen x 2 rijen op liggend voor zes', () => {
    const four = applyTemplate(comp(40, 40), 'grid', ids(4))
    expect(new Set(four.placements.map((p) => p.x.toFixed(6))).size).toBe(2)
    const six = applyTemplate(comp(90, 60), 'grid', ids(6))
    expect(new Set(six.placements.map((p) => p.y.toFixed(6))).size).toBe(2)
    const sixTall = applyTemplate(comp(60, 90), 'grid', ids(6))
    expect(new Set(sixTall.placements.map((p) => p.y.toFixed(6))).size).toBe(3)
  })

  it('grid gebruikt hoogstens zes irissen', () => {
    expect(applyTemplate(comp(30, 30), 'grid', ids(9)).placements).toHaveLength(6)
  })
})

describe('applyTemplate: behoud en randgevallen', () => {
  const base = (): Composition => ({
    ...comp(70, 50, [
      { irisId: 'iris_2', x: 0.1, y: 0.2, size: 0.3, rotation: 0.5, opacity: 0.6, blend: 'screen', clip: { angle: 1, offset: 0.2, softness: 0.1 } },
    ]),
    texts: [{ id: 't', text: 'Anna', font: 'Georgia', size: 0.05, color: '#ffffff', x: 0.5, y: 0.9, align: 'center', opacity: 1, letterSpacing: 0 }],
  })

  it('wijzigt de invoer niet en behoudt achtergrond, effecten en teksten', () => {
    const c = base()
    const snapshot = JSON.stringify(c)
    const out = applyTemplate(c, 'duo', ['iris_1', 'iris_2'])
    expect(JSON.stringify(c)).toBe(snapshot)
    expect(out.background).toBe(c.background)
    expect(out.effects).toBe(c.effects)
    expect(out.texts).toBe(c.texts)
  })

  it('behoudt draaiing, dekking en mengwijze, en wist een oude afsnijding', () => {
    const out = applyTemplate(base(), 'duo', ['iris_1', 'iris_2'])
    const p = out.placements.find((x) => x.irisId === 'iris_2')!
    expect(p).toMatchObject({ rotation: 0.5, opacity: 0.6, blend: 'screen' })
    expect(p.clip).toBeUndefined()
  })

  it('duo-merge verrekent de draaiing van de iris in de afsnijhoek', () => {
    const out = applyTemplate(base(), 'duo-merge', ['iris_1', 'iris_2'])
    const [a, b] = out.placements
    expect(a.clip!.angle + a.rotation).toBeCloseTo(0, 9)
    expect(b.clip!.angle + b.rotation).toBeCloseTo(Math.PI, 9)
    expect(b.clip!.softness).toBeCloseTo(0.1, 9) // eerder gekozen zachtheid blijft
  })

  it('free laat de plaatsingen ongemoeid', () => {
    const c = base()
    const out = applyTemplate(c, 'free', ['iris_1', 'iris_2', 'iris_3'])
    expect(out.template).toBe('free')
    expect(out.placements).toBe(c.placements)
  })

  it('te weinig irissen: wat er is wordt gecentreerd, zonder afsnijding', () => {
    for (const t of ['duo', 'duo-merge', 'trio', 'grid'] as const) {
      const out = applyTemplate(comp(30, 30), t, ['iris_1'])
      expect(out.placements).toHaveLength(1)
      expect(out.placements[0]).toMatchObject({ x: 0.5, y: 0.5 })
      expect(out.placements[0].clip).toBeUndefined()
    }
    const two = applyTemplate(comp(70, 50), 'trio', ids(2))
    expect(two.placements).toHaveLength(2)
    expectNoOverlap(two)
  })

  it('geen irissen of dubbele ids', () => {
    expect(applyTemplate(comp(30, 30), 'duo', []).placements).toEqual([])
    expect(applyTemplate(comp(30, 30), 'duo', ['a', 'a', 'b']).placements.map((p) => p.irisId)).toEqual(['a', 'b'])
  })

  it('templateSlots geeft niets voor free', () => {
    expect(templateSlots('free', 3, 1, 1)).toEqual([])
  })
})
