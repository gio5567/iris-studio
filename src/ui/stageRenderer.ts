// Toegang tot de renderer van het werkvenster, voor onderdelen buiten het
// werkvenster (exporteren, opschalen). Eigendom van de hoofdsessie.
import type { Renderer } from '../render/types'

let current: Renderer | null = null

export function setStageRenderer(r: Renderer | null) {
  current = r
}

/** De renderer van het werkvenster. Gooit een fout als het werkvenster nog niet gestart is. */
export function getStageRenderer(): Renderer {
  if (!current) throw new Error('Het werkvenster is nog niet gestart')
  return current
}
