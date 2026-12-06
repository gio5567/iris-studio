// De zes effecten rond de iris. Elk effect staat in een eigen bestand en volgt
// het contract in ./types.ts.
import type { EffectKind, EffectLayer, Id } from '../../core/types'
import { dustEffect } from './dust'
import { glowEffect } from './glow'
import { nebulaEffect } from './nebula'
import { raysEffect } from './rays'
import { smokeEffect } from './smoke'
import type { EffectDefinition } from './types'
import { waterEffect } from './water'

/** Alle effecten, in de volgorde waarin de app ze toont. */
export const EFFECT_LIST: EffectDefinition[] = [glowEffect, raysEffect, nebulaEffect, smokeEffect, waterEffect, dustEffect]

export function getEffect(kind: EffectKind): EffectDefinition | undefined {
  return EFFECT_LIST.find((e) => e.kind === kind)
}

/** De waarden voor u_params[0..7] van een laag: ontbrekende sleutels krijgen de standaardwaarde. */
export function effectParamValues(def: EffectDefinition, params: Record<string, number> | undefined): number[] {
  const out = new Array<number>(8).fill(0)
  def.params.slice(0, 8).forEach((d, i) => {
    const v = params?.[d.key]
    out[i] = typeof v === 'number' && Number.isFinite(v) ? Math.min(d.max, Math.max(d.min, v)) : d.default
  })
  return out
}

/** Een nieuwe effectlaag met de standaardinstellingen van het effect. */
export function createEffectLayer(kind: EffectKind, id: Id, seed = Math.floor(Math.random() * 1000)): EffectLayer {
  const def = getEffect(kind)
  if (!def) throw new Error(`Onbekend effect: ${kind}`)
  const params: Record<string, number> = {}
  for (const d of def.params) params[d.key] = d.default
  return { id, kind, enabled: true, target: 'all', seed, params, ...def.defaults }
}
