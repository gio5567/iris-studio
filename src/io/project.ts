// Het projectbestand (.irisproject): een zip met project.json en alle
// pixelgegevens waar het project naar verwijst, zonder verlies opgeslagen.
//
//   project.json     { format, formatVersion, project, rasters[], masks[] }
//   rasters/N.png    een Raster als PNG (16 bit; 8 bit als dat zonder verlies kan)
//   masks/N.png      een Mask als grijze 8-bit PNG

import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { assets } from '../core/assets'
import type { Id, Mask, Project, Raster } from '../core/types'
import { IoError, yieldToUi } from './errors'
import { concatParts, decodeMaskPng, decodePngBytes, encodeMaskPng, encodeRasterPng } from './png'
import { isEightBitExact } from './raster'

export const PROJECT_EXTENSION = '.irisproject'
const FORMAT = 'iris-studio-project'
const FORMAT_VERSION = 1

interface AssetEntry {
  id: Id
  file: string
  width: number
  height: number
}

interface Manifest {
  format: typeof FORMAT
  formatVersion: number
  project: Project
  rasters: AssetEntry[]
  masks: AssetEntry[]
}

/** Alle asset-ids waar een project naar verwijst. */
export function referencedAssetIds(project: Project): { rasters: Id[]; masks: Id[] } {
  const rasters = new Set<Id>()
  const masks = new Set<Id>()
  for (const photo of project.photos) rasters.add(photo.id)
  for (const iris of project.irises) {
    rasters.add(iris.photoId)
    for (const patch of iris.healPatches) rasters.add(patch.assetId)
    if (iris.geometry.autoMaskId) masks.add(iris.geometry.autoMaskId)
  }
  if (project.composition.background.imageId) rasters.add(project.composition.background.imageId)
  return { rasters: [...rasters], masks: [...masks] }
}

/** Een Raster zonder verlies als PNG: zo klein mogelijk, maar altijd exact terug te lezen. */
export function encodeRasterLossless(raster: Raster): Uint8Array<ArrayBuffer> {
  return concatParts(encodeRasterPng(raster, { sixteenBit: !isEightBitExact(raster), alpha: 'auto', level: 3 }))
}

export function decodeRasterLossless(bytes: Uint8Array): Raster {
  return decodePngBytes(bytes).raster
}

export interface SaveProjectOptions {
  onProgress?: (fraction: number) => void
  /** Waar de pixels vandaan komen; standaard de assets van de app. */
  getRaster?: (id: Id) => Raster | undefined
  getMask?: (id: Id) => Mask | undefined
}

/** Sla het project op met alle foto's, maskers en instellingen (een bestand). */
export async function saveProjectToBlob(project: Project, opts: SaveProjectOptions = {}): Promise<Blob> {
  const getRaster = opts.getRaster ?? assets.getRaster
  const getMask = opts.getMask ?? assets.getMask
  const ids = referencedAssetIds(project)
  const total = ids.rasters.length + ids.masks.length + 1
  let done = 0
  const step = async () => {
    opts.onProgress?.(++done / total)
    await yieldToUi()
  }

  const files: Zippable = {}
  const rasters: AssetEntry[] = []
  const masks: AssetEntry[] = []
  for (const id of ids.rasters) {
    const raster = getRaster(id)
    // Ontbreekt er iets (zou niet mogen), dan slaan we de rest toch op.
    if (raster) {
      const file = `rasters/${rasters.length}.png`
      files[file] = [encodeRasterLossless(raster), { level: 0 }]
      rasters.push({ id, file, width: raster.width, height: raster.height })
    }
    await step()
  }
  for (const id of ids.masks) {
    const mask = getMask(id)
    if (mask) {
      const file = `masks/${masks.length}.png`
      files[file] = [encodeMaskPng(mask), { level: 0 }]
      masks.push({ id, file, width: mask.width, height: mask.height })
    }
    await step()
  }
  const manifest: Manifest = { format: FORMAT, formatVersion: FORMAT_VERSION, project, rasters, masks }
  files['project.json'] = [strToU8(JSON.stringify(manifest)), { level: 6 }]
  const zip = zipSync(files) as Uint8Array<ArrayBuffer>
  opts.onProgress?.(1)
  return new Blob([zip], { type: 'application/octet-stream' })
}

function isProject(p: unknown): p is Project {
  if (typeof p !== 'object' || p === null) return false
  const q = p as Partial<Project>
  return q.version === 1 && Array.isArray(q.photos) && Array.isArray(q.irises) && typeof q.composition === 'object' && q.composition !== null && Array.isArray(q.composition.placements) && typeof q.exportSettings === 'object' && q.exportSettings !== null
}

export interface LoadProjectOptions {
  onProgress?: (fraction: number) => void
  /** Waar de pixels heen gaan; standaard de assets van de app. */
  putRaster?: (id: Id, raster: Raster) => void
  putMask?: (id: Id, mask: Mask) => void
}

const NOT_A_PROJECT = 'Dit is geen projectbestand van Iris Studio, of het bestand is beschadigd.'

/** Open een projectbestand: zet alle pixels terug in assets en geef het project terug. */
export async function loadProjectFromBlob(blob: Blob, opts: LoadProjectOptions = {}): Promise<Project> {
  const putRaster = opts.putRaster ?? assets.putRaster
  const putMask = opts.putMask ?? assets.putMask
  let files: Record<string, Uint8Array>
  let manifest: Manifest
  try {
    files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    manifest = JSON.parse(strFromU8(files['project.json'])) as Manifest
  } catch (cause) {
    throw new IoError(NOT_A_PROJECT, { cause })
  }
  if (manifest?.format !== FORMAT || !Array.isArray(manifest.rasters) || !Array.isArray(manifest.masks)) throw new IoError(NOT_A_PROJECT)
  if (manifest.formatVersion > FORMAT_VERSION) throw new IoError('Dit project is gemaakt met een nieuwere versie van Iris Studio en kan hier niet worden geopend.')
  if (!isProject(manifest.project)) throw new IoError(NOT_A_PROJECT)

  // Eerst alles uitpakken, dan pas in de app zetten: bij een beschadigd bestand blijft de app zoals hij was.
  const rasters: [Id, Raster][] = []
  const masks: [Id, Mask][] = []
  const total = manifest.rasters.length + manifest.masks.length || 1
  let done = 0
  try {
    for (const entry of manifest.rasters) {
      rasters.push([entry.id, decodeRasterLossless(files[entry.file])])
      opts.onProgress?.(++done / total)
      await yieldToUi()
    }
    for (const entry of manifest.masks) {
      masks.push([entry.id, decodeMaskPng(files[entry.file])])
      opts.onProgress?.(++done / total)
      await yieldToUi()
    }
  } catch (cause) {
    throw new IoError('Het projectbestand is beschadigd: een van de foto\'s erin kon niet worden gelezen.', { cause })
  }
  const have = new Set(rasters.map(([id]) => id))
  for (const photo of manifest.project.photos) {
    if (!have.has(photo.id)) throw new IoError(`Het projectbestand is niet compleet: de foto "${photo.name}" ontbreekt.`)
  }
  for (const [id, raster] of rasters) putRaster(id, raster)
  for (const [id, mask] of masks) putMask(id, mask)
  return manifest.project
}
