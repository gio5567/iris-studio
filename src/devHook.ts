// Alleen tijdens ontwikkelen: maakt de store en hulpfuncties bereikbaar vanuit
// de browserconsole als window.__iris, om te testen zonder de hele app te
// doorlopen. Eigendom van de hoofdsessie.
import { assets } from './core/assets'
import { newId, useStore } from './core/store'
import { makeDemoEye, makeSyntheticEye } from './demo/syntheticIris'

function addDemo(index = 0) {
  const eye = makeDemoEye(index)
  const id = newId('photo')
  assets.putRaster(id, eye.raster)
  const irisId = useStore.getState().addPhoto(
    { id, name: `Voorbeeld ${index + 1}`, width: eye.raster.width, height: eye.raster.height, bitDepth: 16, source: 'demo' },
    { iris: eye.truth.iris, pupil: eye.truth.pupil, feather: 0.04, pupilFeather: 0.08, maskStrokes: [], autoDetected: true },
  )
  return irisId
}

export const devHook = { useStore, assets, newId, makeDemoEye, makeSyntheticEye, addDemo }

declare global {
  interface Window {
    __iris?: typeof devHook
  }
}

if (import.meta.env.DEV) window.__iris = devHook
