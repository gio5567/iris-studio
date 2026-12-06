// Project bewaren, openen en opnieuw beginnen: de stappen die bij de knoppen horen.

import { assets } from '../core/assets'
import { defaultProject, showError, useStore, withBusy } from '../core/store'
import type { Project } from '../core/types'
import { IoError, isAbort, yieldToUi } from './errors'
import { PROJECT_EXTENSION, loadProjectFromBlob, referencedAssetIds, saveProjectToBlob } from './project'
import { chooseSaveTarget, safeFileName } from './save'

/** true als er werk in het project zit dat verloren kan gaan. */
export function projectHasWork(project: Project): boolean {
  return project.irises.length > 0 || project.composition.texts.length > 0 || project.composition.effects.length > 0
}

function confirmDiscard(question: string): boolean {
  if (!projectHasWork(useStore.getState().project)) return true
  return typeof window === 'undefined' || window.confirm(question)
}

/** Haal de pixels weg van het vorige project, voor zover het nieuwe ze niet gebruikt. */
function releaseAssets(previous: Project, next: Project) {
  const keep = referencedAssetIds(next)
  const keepSet = new Set([...keep.rasters, ...keep.masks])
  const old = referencedAssetIds(previous)
  for (const id of [...old.rasters, ...old.masks]) if (!keepSet.has(id)) assets.remove(id)
}

/** Bewaar het project in een bestand. Geeft de bestandsnaam terug, of null als de gebruiker afbrak. */
export async function saveProjectInteractive(): Promise<string | null> {
  const project = useStore.getState().project
  // Eerst vragen waar het bestand moet komen (mag alleen direct na de klik), dan pas inpakken.
  const target = await chooseSaveTarget(safeFileName(project.name, 'Irisproject') + PROJECT_EXTENSION)
  if (!target) return null
  try {
    await withBusy('Het project wordt bewaard…', async (setProgress) => {
      await yieldToUi()
      const blob = await saveProjectToBlob(project, { onProgress: setProgress })
      await target.write(blob)
    })
    return target.name
  } catch (err) {
    await target.discard()
    if (isAbort(err)) return null
    console.error('Project bewaren mislukt:', err)
    showError(err instanceof IoError ? err.message : 'Het project kon niet worden bewaard. Controleer of er genoeg ruimte op de schijf is en probeer het opnieuw.')
    return null
  }
}

/** Open een projectbestand, na een vraag als er nog werk open staat. Geeft true terug als het gelukt is. */
export async function openProjectFile(file: Blob): Promise<boolean> {
  if (!confirmDiscard('U opent een ander project. Wijzigingen in het huidige project die u niet hebt bewaard gaan verloren.\n\nWilt u doorgaan?')) return false
  const previous = useStore.getState().project
  try {
    const project = await withBusy('Het project wordt geopend…', async (setProgress) => {
      await yieldToUi()
      return loadProjectFromBlob(file, { onProgress: setProgress })
    })
    useStore.getState().replaceProject(project)
    releaseAssets(previous, project)
    return true
  } catch (err) {
    if (!(err instanceof IoError)) console.error('Project openen mislukt:', err)
    showError(err instanceof IoError ? err.message : 'Het project kon niet worden geopend. Het bestand is misschien beschadigd.')
    return false
  }
}

/** Begin een leeg project, na een vraag als er nog werk open staat. */
export function startNewProject(): boolean {
  if (!confirmDiscard('U begint een nieuw, leeg project. Wijzigingen in het huidige project die u niet hebt bewaard gaan verloren.\n\nWilt u doorgaan?')) return false
  const previous = useStore.getState().project
  const next = defaultProject()
  useStore.getState().replaceProject(next)
  useStore.getState().setUi({ step: 'import' })
  releaseAssets(previous, next)
  return true
}
