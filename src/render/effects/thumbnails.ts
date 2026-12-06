// Kleine voorbeeldplaatjes van de effecten voor de galerij in stap 4.
import type { EffectKind } from '../../core/types'
import { EFFECT_LIST } from './index'
import { EffectPreview } from './preview/gl'

let cache: Partial<Record<EffectKind, string>> | null = null

/**
 * Tekent van elk effect een klein plaatje (data-URL). Het resultaat wordt
 * onthouden. Lukt het niet (geen WebGL2), dan ontbreekt het plaatje gewoon.
 */
export function effectThumbnails(sizePx = 160): Partial<Record<EffectKind, string>> {
  if (cache) return cache
  const out: Partial<Record<EffectKind, string>> = {}
  try {
    const canvas = document.createElement('canvas')
    canvas.width = sizePx
    canvas.height = sizePx
    const preview = new EffectPreview(canvas)
    for (const def of EFFECT_LIST) {
      const res = preview.draw(def, { seed: 3, size: Math.min(def.defaults.size, 2.6), view: 2.5 })
      if (res.ok) out[def.kind] = canvas.toDataURL('image/jpeg', 0.85)
    }
    preview.dispose()
  } catch (e) {
    console.warn('Voorbeeldplaatjes van de effecten konden niet worden gemaakt', e)
  }
  cache = out
  return out
}
