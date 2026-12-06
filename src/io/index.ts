// Importeren, exporteren en het projectbestand. Dit is het aanspreekpunt voor
// de rest van de app; de onderdelen staan in de bestanden ernaast.

import { assets } from '../core/assets'
import { defaultGeometry, newId, showError, useStore } from '../core/store'
import type { Id, IrisGeometry, PhotoMeta, Raster } from '../core/types'
import { detectIris } from '../detect'
import { decodeFile, extensionOf } from './decode'
import { IoError, isAbort, yieldToUi } from './errors'
import { PROJECT_EXTENSION } from './project'
import { openProjectFile } from './projectActions'

export { ACCEPTED_EXTENSIONS, decodeFile, type DecodedPhoto } from './decode'
export { encodeRaster, type EncodeOptions } from './encode'
export { IoError, isAbort } from './errors'
export { PROJECT_EXTENSION, loadProjectFromBlob, saveProjectToBlob } from './project'
export { chooseSaveTarget, saveBlobAs, type SaveTarget } from './save'

/** De melding voor de gebruiker bij een fout. */
export function userMessage(err: unknown, fallback: string): string {
  return err instanceof IoError ? err.message : fallback
}

function setBusy(label: string, progress: number | null) {
  useStore.getState().setUi({ busy: { label, progress } })
}

/**
 * Voer een taak uit met de voortgangsbalk in beeld. Loopt er al een taak (de
 * aanroeper toont dan zelf voortgang), dan blijft die balk staan.
 */
async function busyUnlessBusy<T>(label: string, task: (own: boolean) => Promise<T>): Promise<T> {
  if (useStore.getState().ui.busy) return task(false)
  setBusy(label, null)
  try {
    return await task(true)
  } finally {
    useStore.getState().setUi({ busy: null })
  }
}

/** Pixels in assets zetten, de iris opsporen en de foto aan het project toevoegen. */
async function addRaster(raster: Raster, meta: Omit<PhotoMeta, 'id'>): Promise<Id> {
  const photo: PhotoMeta = { ...meta, id: newId('photo'), width: raster.width, height: raster.height }
  let geometry: IrisGeometry = defaultGeometry(photo)
  let maskId: Id | undefined
  try {
    const found = await detectIris(raster)
    geometry = { ...geometry, iris: found.iris, pupil: found.pupil, autoDetected: true }
    if (found.occlusion) {
      maskId = newId('mask')
      assets.putMask(maskId, found.occlusion)
      geometry.autoMaskId = maskId
    }
  } catch (err) {
    // Opsporen niet gelukt: de gebruiker zet de cirkels in stap 2 zelf goed.
    console.warn('Iris opsporen mislukt, standaardcirkels gebruikt:', err)
  }
  assets.putRaster(photo.id, raster)
  return useStore.getState().addPhoto(photo, geometry)
}

/** Voeg een al ingelezen Raster toe als foto (voor de voorbeeldirissen en focus stacking). */
export async function importRaster(raster: Raster, meta: Omit<PhotoMeta, 'id'>): Promise<Id> {
  return busyUnlessBusy('De iris wordt opgezocht…', async () => {
    await yieldToUi()
    return addRaster(raster, meta)
  })
}

/**
 * Importeer bestanden in het project: inlezen, pixels in assets zetten, de
 * iris automatisch opsporen (detectIris) en via store.addPhoto toevoegen.
 * Toont voortgang en meldt fouten in gewoon Nederlands (showError).
 * Een projectbestand (.irisproject) wordt als project geopend.
 * Geeft de ids van de nieuwe irissen terug.
 */
export async function importFiles(files: File[]): Promise<Id[]> {
  const projectFile = files.find((f) => extensionOf(f.name) === PROJECT_EXTENSION)
  if (projectFile) {
    await openProjectFile(projectFile)
    return []
  }
  if (!files.length) return []

  const ids: Id[] = []
  const problems: string[] = []
  await busyUnlessBusy("Foto's openen…", async (own) => {
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const label = files.length > 1 ? `Foto ${i + 1} van ${files.length} openen: ${file.name}` : `Foto openen: ${file.name}`
      if (own) setBusy(label, files.length > 1 ? i / files.length : null)
      await yieldToUi()
      try {
        const { raster, meta } = await decodeFile(file)
        if (own) setBusy(`De iris wordt opgezocht in ${file.name}…`, files.length > 1 ? (i + 0.5) / files.length : null)
        await yieldToUi()
        ids.push(await addRaster(raster, meta))
      } catch (err) {
        if (isAbort(err)) break
        if (!(err instanceof IoError)) console.error(`Openen van ${file.name} mislukt:`, err)
        problems.push(userMessage(err, `Het bestand "${file.name}" kon niet worden geopend. Het is misschien beschadigd.`))
      }
    }
  })
  if (problems.length) {
    const shown = problems.slice(0, 3).join(' ')
    showError(problems.length > 3 ? `${shown} (En nog ${problems.length - 3} andere bestanden konden niet worden geopend.)` : shown)
  }
  return ids
}
