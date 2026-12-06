// Opslag voor grote pixelbuffers. Die horen niet in de store: ze zouden de
// geschiedenis voor ongedaan maken opblazen. De store verwijst ernaar met een id.

import { useSyncExternalStore } from 'react'
import type { Id, Mask, Raster } from './types'

const rasters = new Map<Id, Raster>()
const masks = new Map<Id, Mask>()
const versions = new Map<Id, number>()
const listeners = new Set<() => void>()
let globalVersion = 0

function bump(id: Id) {
  versions.set(id, (versions.get(id) ?? 0) + 1)
  globalVersion++
  for (const l of listeners) l()
}

export const assets = {
  putRaster(id: Id, raster: Raster) {
    rasters.set(id, raster)
    bump(id)
  },
  getRaster(id: Id): Raster | undefined {
    return rasters.get(id)
  },
  putMask(id: Id, mask: Mask) {
    masks.set(id, mask)
    bump(id)
  },
  getMask(id: Id): Mask | undefined {
    return masks.get(id)
  },
  has(id: Id): boolean {
    return rasters.has(id) || masks.has(id)
  },
  remove(id: Id) {
    rasters.delete(id)
    masks.delete(id)
    bump(id)
  },
  clear() {
    rasters.clear()
    masks.clear()
    versions.clear()
    globalVersion++
    for (const l of listeners) l()
  },
  /** Loopt op bij elke wijziging van deze asset; handig als cache-sleutel. */
  version(id: Id): number {
    return versions.get(id) ?? 0
  },
  globalVersion(): number {
    return globalVersion
  },
  rasterIds(): Id[] {
    return [...rasters.keys()]
  },
  maskIds(): Id[] {
    return [...masks.keys()]
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

/** React-hook: laat een component opnieuw tekenen als er assets wijzigen. */
export function useAssetsVersion(): number {
  return useSyncExternalStore(assets.subscribe, assets.globalVersion)
}
