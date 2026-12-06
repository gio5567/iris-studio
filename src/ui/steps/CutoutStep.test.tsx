import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, expect, test } from 'vitest'
import { assets } from '../../core/assets'
import { defaultProject, defaultUi, newId, useStore } from '../../core/store'
import { makeSyntheticEye } from '../../demo/syntheticIris'
import { detectIrisSync } from '../../detect'
import { CutoutOverlay } from '../overlays/CutoutOverlay'
import { CutoutPanel } from './CutoutStep'

// Er is geen browser in de tests: we renderen naar tekst. Daarbij toont de
// store zijn begintoestand; kopieer daarom eerst de actuele toestand erin.
function render(node: ReactNode): string {
  Object.assign(useStore.getInitialState(), useStore.getState())
  return renderToString(node)
}

beforeEach(() => {
  assets.clear()
  useStore.setState({ project: defaultProject(), ui: defaultUi(), past: [], future: [], gestureBase: null })
})

function addEye() {
  const eye = makeSyntheticEye({ width: 534, height: 356, seed: 2 })
  const id = newId('photo')
  assets.putRaster(id, eye.raster)
  const d = detectIrisSync(eye.raster)
  useStore.getState().addPhoto(
    { id, name: 'Test', width: eye.raster.width, height: eye.raster.height, bitDepth: 16, source: 'demo' },
    { iris: d.iris, pupil: d.pupil, feather: 0.04, pupilFeather: 0.08, maskStrokes: [], autoDetected: true },
  )
}

const view = { scale: 1, tx: 0, ty: 0 }
const overlay = () => render(<CutoutOverlay view={view} width={800} height={600} toScene={(x, y) => [x, y]} />)

test('zonder foto verwijst het paneel naar stap 1', () => {
  expect(render(<CutoutPanel />)).toContain('nog geen foto')
  expect(overlay()).toBe('')
})

test('paneel toont alle opties van de stap', () => {
  addEye()
  useStore.getState().setUi({ tool: 'mask' })
  const html = render(<CutoutPanel />)
  for (const text of ['Opnieuw automatisch zoeken', 'Cirkels', 'Penseel', 'Verschuiven', 'Verbergen', 'Weer tonen', 'Grootte van het penseel', 'Zachtheid van het penseel', 'Penseelstreken wissen', 'Masker tonen', 'Zachte buitenrand', 'Zachte pupilrand', 'Breedte van de iris', 'Draaiing van de pupil', 'Verder naar stap 3']) {
    expect(html).toContain(text)
  }
  expect(html).toContain('automatisch gevonden')
  expect(html).not.toContain('niet zeker')
})

test('overlay: grepen bij cirkels, penseellaag bij penseel, alleen lijnen bij verschuiven', () => {
  addEye()
  useStore.getState().setUi({ tool: 'geometry' })
  const geo = overlay()
  expect(geo.match(/cutout-handle/g)?.length).toBe(10)
  useStore.getState().setUi({ tool: 'mask' })
  expect(overlay()).toContain('overlay-capture')
  useStore.getState().setUi({ tool: 'pan' })
  const pan = overlay()
  expect(pan).toContain('cutout-outline')
  expect(pan).not.toContain('cutout-handle')
})
