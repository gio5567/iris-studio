import { describe, expect, it } from 'vitest'
import { EFFECT_COMMON_GLSL } from './common'
import { createEffectLayer, effectParamValues, EFFECT_LIST, getEffect } from './index'
import { EFFECT_UNIFORMS_GLSL } from './types'

const KINDS = ['glow', 'rays', 'nebula', 'smoke', 'water', 'dust'] as const

/** Haal commentaar weg, zodat we alleen echte code controleren. */
function code(glsl: string): string {
  return glsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('EFFECT_COMMON_GLSL', () => {
  it('biedt de afgesproken hulpfuncties', () => {
    const c = code(EFFECT_COMMON_GLSL)
    for (const sig of ['float hash11(float', 'float hash21(vec2', 'vec2 hash22(vec2', 'float vnoise(vec2', 'float fbm(vec2 p, int octaves)', 'vec3 irisColorAt(float', 'vec3 effectColor()']) {
      expect(c).toContain(sig)
    }
  })
  it('declareert zelf geen uniforms en rekent niet in pixels', () => {
    const c = code(EFFECT_COMMON_GLSL)
    expect(c).not.toMatch(/\buniform\b/)
    expect(c).not.toMatch(/gl_FragCoord|dFdx|dFdy|fwidth|textureSize/)
  })
})

describe('EFFECT_LIST', () => {
  it('bevat de zes effecten, elk een keer', () => {
    expect(EFFECT_LIST.map((e) => e.kind).sort()).toEqual([...KINDS].sort())
    for (const k of KINDS) expect(getEffect(k)?.kind).toBe(k)
  })

  describe.each(EFFECT_LIST.map((e) => [e.kind, e] as const))('%s', (_kind, def) => {
    const c = code(def.glsl)

    it('heeft Nederlandse naam, uitleg en zinnige standaardwaarden', () => {
      expect(def.label.length).toBeGreaterThan(2)
      expect(def.description.length).toBeGreaterThan(20)
      expect(def.defaults.strength).toBeGreaterThan(0)
      expect(def.defaults.strength).toBeLessThanOrEqual(1)
      expect(def.defaults.size).toBeGreaterThan(1)
      expect(def.defaults.color).toMatch(/^#[0-9a-f]{6}$/)
      expect(def.defaults.opacity).toBeGreaterThan(0)
      expect(def.defaults.useIrisColors).toBe(true)
    })

    it('heeft hoogstens 8 regelaars met unieke sleutel, uitleg en geldig bereik', () => {
      expect(def.params.length).toBeLessThanOrEqual(8)
      expect(new Set(def.params.map((p) => p.key)).size).toBe(def.params.length)
      for (const p of def.params) {
        expect(p.label.length).toBeGreaterThan(2)
        expect(p.help.length).toBeGreaterThan(20)
        expect(p.min).toBeLessThan(p.max)
        expect(p.default).toBeGreaterThanOrEqual(p.min)
        expect(p.default).toBeLessThanOrEqual(p.max)
        expect(p.step).toBeGreaterThan(0)
      }
    })

    it('definieert precies vec4 effect(vec2 p) en houdt zich aan het contract', () => {
      expect(c.match(/vec4\s+effect\s*\(\s*vec2\s+p\s*\)/g)).toHaveLength(1)
      expect(c).not.toMatch(/\buniform\b/)
      expect(c).not.toMatch(/gl_FragCoord|dFdx|dFdy|fwidth|textureSize/)
      expect(c).not.toMatch(/\bwhile\b/)
      expect(c).toMatch(/u_size|fxFade|fxReach/)
      expect(c).toMatch(/irisColorAt|effectColor/)
      // Geen fbm met meer dan 6 lagen.
      for (const m of c.matchAll(/fbm\([^;]*?,\s*(\d+)\)/g)) expect(Number(m[1])).toBeLessThanOrEqual(6)
    })

    it('gebruikt alleen u_params die bestaan', () => {
      for (const m of c.matchAll(/u_params\[(\d+)\]/g)) expect(Number(m[1])).toBeLessThan(def.params.length)
    })

    it('geeft eigen hulpfuncties het voorvoegsel van het effect', () => {
      const names = [...c.matchAll(/^\s*(?:float|vec2|vec3|vec4|mat2)\s+(\w+)\s*\(/gm)].map((m) => m[1])
      for (const n of names) if (n !== 'effect') expect(n.startsWith(`${def.kind}_`)).toBe(true)
    })

    it('accolades en haakjes zijn in balans', () => {
      const full = code(EFFECT_UNIFORMS_GLSL + EFFECT_COMMON_GLSL + def.glsl)
      for (const [open, close] of [['{', '}'], ['(', ')'], ['[', ']']]) {
        expect(full.split(open).length).toBe(full.split(close).length)
      }
    })
  })
})

describe('hulpfuncties', () => {
  it('effectParamValues vult 8 waarden, met standaarden en begrenzing', () => {
    const def = getEffect('rays')!
    const v = effectParamValues(def, { count: 9999, sharpness: 0.2, onbekend: 5 })
    expect(v).toHaveLength(8)
    expect(v[0]).toBe(def.params[0].max)
    expect(v[1]).toBe(0.2)
    expect(v[2]).toBe(def.params[2].default)
    expect(effectParamValues(def, undefined)[0]).toBe(def.params[0].default)
    expect(effectParamValues(def, { count: Number.NaN })[0]).toBe(def.params[0].default)
  })

  it('createEffectLayer maakt een volledige laag', () => {
    const layer = createEffectLayer('nebula', 'fx_1', 7)
    const def = getEffect('nebula')!
    expect(layer).toMatchObject({ id: 'fx_1', kind: 'nebula', enabled: true, target: 'all', seed: 7, ...def.defaults })
    expect(Object.keys(layer.params)).toEqual(def.params.map((p) => p.key))
  })
})
