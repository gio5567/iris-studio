import { expect, test } from 'vitest'
import { assets } from '../core/assets'
import { defaultProject, getActiveIris, useStore } from '../core/store'
import { makeSyntheticEye } from '../demo/syntheticIris'
import { clearHeals, healReflectionsAuto, healStroke, undoLastHeal } from './actions'

// Zonder browser is er geen worker: de acties rekenen dan zelf. Dit test de
// hele weg via de store: herstelstukjes in assets, healPatches in het project,
// en ongedaan maken.
test('zoeken en weghalen, penseel, en ongedaan maken via de store', async () => {
  const store = useStore.getState()
  store.replaceProject(defaultProject())
  const eye = makeSyntheticEye({ width: 1068, height: 712, seed: 2, color: 'green', noise: 0.01 })
  assets.putRaster('photo_test', eye.raster)
  store.addPhoto(
    { id: 'photo_test', name: 'test', width: 1068, height: 712, bitDepth: 16, source: 'demo' },
    { iris: eye.truth.iris, pupil: eye.truth.pupil, feather: 0.04, pupilFeather: 0.08, maskStrokes: [], autoDetected: true },
  )
  const iris = () => getActiveIris(useStore.getState())!
  const pastBefore = useStore.getState().past.length

  expect(await healReflectionsAuto()).toBe(2)
  expect(iris().healPatches.length).toBe(2)
  expect(useStore.getState().past.length).toBe(pastBefore + 1) // een stap
  expect(useStore.getState().ui.busy).toBeNull()
  for (const p of iris().healPatches) {
    const r = assets.getRaster(p.assetId)!
    expect(r.width).toBe(p.width)
    expect(r.height).toBe(p.height)
  }

  // Nog een keer zoeken: de reflecties zijn al weg, dus niets gevonden.
  expect(await healReflectionsAuto()).toBe(0)
  expect(iris().healPatches.length).toBe(2)

  // Penseel over een stuk iris, deels over een eerder herstelde plek.
  const first = iris().healPatches[0]
  expect(await healStroke([first.x + first.width - 10, first.y + 20, first.x + first.width + 30, first.y + 60], 40)).toBe(1)
  expect(iris().healPatches.length).toBe(3)

  undoLastHeal()
  expect(iris().healPatches.length).toBe(2)
  undoLastHeal() // de twee reflecties zijn in een keer hersteld en gaan samen weg
  expect(iris().healPatches.length).toBe(0)

  useStore.getState().undo()
  expect(iris().healPatches.length).toBe(2)
  clearHeals()
  expect(iris().healPatches.length).toBe(0)
})
