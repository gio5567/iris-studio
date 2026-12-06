// Stap 2: de iris uitsnijden. Het paneel rechts; de handgrepen en het penseel
// in het werkvenster staan in ../overlays/CutoutOverlay.tsx.

import { useEffect } from 'react'
import { assets } from '../../core/assets'
import { clamp, ellipseRadius } from '../../core/geometry'
import { newId, showError, updateActiveIris, useActiveIris, useStore, withBusy } from '../../core/store'
import type { Ellipse, Id, ToolId } from '../../core/types'
import { detectIris, getLastDetection, LOW_CONFIDENCE } from '../../detect'
import { Button, Choice, NeedsIris, NextStepButton, Note, Section, Slider, Toggle } from '../controls'

type CutoutTool = 'geometry' | 'mask' | 'pan'

const DEFAULT_FEATHER = 0.04
const DEFAULT_PUPIL_FEATHER = 0.08
/** De beginwaarde van de penseelgrootte in de store; die passen we aan de foto aan. */
const STORE_DEFAULT_BRUSH = 80

/** Een ellips telt als "ovaal" zodra breedte en hoogte merkbaar verschillen. */
function isOval(e: Ellipse): boolean {
  return Math.abs(e.rx - e.ry) > Math.max(0.5, 0.002 * Math.max(e.rx, e.ry))
}

/** Zoek de iris en de pupil opnieuw op en zet het resultaat in het project (een stap voor ongedaan maken). */
async function searchAgain(irisId: Id) {
  const state = useStore.getState()
  const iris = state.project.irises.find((i) => i.id === irisId)
  const raster = iris && assets.getRaster(iris.photoId)
  if (!iris || !raster) {
    showError('De foto van deze iris is niet meer geladen. Open de foto opnieuw in stap 1.')
    return
  }
  try {
    const found = await withBusy('De iris wordt gezocht…', () => detectIris(raster))
    let maskId: Id | undefined
    if (found.occlusion) {
      maskId = newId('mask')
      assets.putMask(maskId, found.occlusion)
    }
    useStore.getState().update((p) => {
      const target = p.irises.find((i) => i.id === irisId)
      if (!target) return
      target.geometry.iris = found.iris
      target.geometry.pupil = found.pupil
      target.geometry.autoMaskId = maskId
      target.geometry.autoDetected = true
    })
  } catch (e) {
    console.error(e)
    showError('Het automatisch zoeken is niet gelukt. Zet de cirkels met de hand op de goede plek.')
  }
}

function setEllipse(which: 'iris' | 'pupil', patch: Partial<Ellipse>) {
  updateActiveIris((i) => {
    Object.assign(i.geometry[which], patch)
    i.geometry.autoDetected = false
  })
}

function EllipseFields({ which, name, maxSize }: { which: 'iris' | 'pupil'; name: string; maxSize: number }) {
  const iris = useActiveIris()
  if (!iris) return null
  const e = iris.geometry[which]
  const px = (v: number) => `${Math.round(v)} beeldpunten`
  return (
    <>
      <Slider
        label={`Breedte van de ${name}`}
        help={`Maakt alleen de breedte van de cirkel om de ${name} groter of kleiner. Gebruik dit als de ${name} op de foto niet rond maar ovaal is.`}
        value={Math.round(e.rx * 2)}
        min={10}
        max={maxSize}
        step={1}
        format={px}
        onChange={(v) => setEllipse(which, { rx: Math.max(2, v / 2) })}
      />
      <Slider
        label={`Hoogte van de ${name}`}
        help={`Maakt alleen de hoogte van de cirkel om de ${name} groter of kleiner.`}
        value={Math.round(e.ry * 2)}
        min={10}
        max={maxSize}
        step={1}
        format={px}
        onChange={(v) => setEllipse(which, { ry: Math.max(2, v / 2) })}
      />
      <Slider
        label={`Draaiing van de ${name}`}
        help={`Draait het ovaal om de ${name}. Dit heeft alleen zin als breedte en hoogte verschillen.`}
        value={Math.round(((e.rotation * 180) / Math.PI) * 2) / 2}
        min={-90}
        max={90}
        step={0.5}
        defaultValue={0}
        format={(v) => `${v.toFixed(1)}°`}
        disabled={!isOval(e)}
        onChange={(v) => setEllipse(which, { rotation: (v * Math.PI) / 180 })}
      />
    </>
  )
}

function CutoutControls() {
  const iris = useActiveIris()
  const photo = useStore((s) => s.project.photos.find((p) => p.id === iris?.photoId))
  const tool = useStore((s) => s.ui.tool)
  const brush = useStore((s) => s.ui.brush)
  const showMask = useStore((s) => s.ui.showMask)
  const busy = useStore((s) => s.ui.busy !== null)
  const setUi = useStore((s) => s.setUi)
  const irisId = iris?.id
  const irisRadius = iris ? ellipseRadius(iris.geometry.iris) : 0

  // Bij binnenkomst: de cirkels zijn het eerste wat de gebruiker controleert.
  useEffect(() => {
    if (useStore.getState().ui.tool !== 'mask') useStore.getState().setUi({ tool: 'geometry' })
  }, [])

  // De beginwaarde van het penseel is voor een kleine foto bedoeld; maak het
  // penseel bij een grote foto meteen bruikbaar groot.
  useEffect(() => {
    const ui = useStore.getState().ui
    if (irisRadius > 0 && ui.brush.size === STORE_DEFAULT_BRUSH) {
      const size = Math.round(clamp(irisRadius * 0.15, 20, 400))
      if (size !== STORE_DEFAULT_BRUSH) useStore.getState().setUi({ brush: { ...ui.brush, size } })
    }
  }, [irisId]) // eslint-disable-line

  if (!iris) return <Note>Klik links in de lijst op de foto waarmee u wilt werken.</Note>

  const g = iris.geometry
  const detection = getLastDetection(assets.getRaster(iris.photoId))
  const lowConfidence = g.autoDetected && detection !== undefined && detection.confidence < LOW_CONFIDENCE
  const activeTool: CutoutTool = tool === 'mask' || tool === 'pan' ? tool : 'geometry'
  const maxDim = photo ? Math.max(photo.width, photo.height) : 4000
  const maxBrush = Math.max(200, Math.round(maxDim / 6))
  const oval = isOval(g.iris) || isOval(g.pupil)
  const pct = (v: number) => `${Math.round(v * 100)}%`

  return (
    <>
      <Section title="Automatisch zoeken">
        {lowConfidence && (
          <Note tone="warning">
            Het programma is er niet zeker van dat het de iris goed heeft gevonden. Kijk of de buitenste cirkel op de rand van de iris ligt en de binnenste op de rand van de pupil, en versleep ze als dat
            nodig is.
          </Note>
        )}
        {!lowConfidence && g.autoDetected && <Note tone="success">De iris is automatisch gevonden. Controleer of de twee cirkels goed liggen.</Note>}
        {!g.autoDetected && <Note>De cirkels zijn met de hand neergezet of aangepast. Controleer of ze goed liggen.</Note>}
        <Button
          wide
          disabled={busy}
          onClick={() => void searchAgain(iris.id)}
          help="Laat het programma de iris en de pupil opnieuw opzoeken. De cirkels die u zelf heeft versleept worden dan vervangen; wat u met het penseel heeft geverfd blijft staan."
        >
          Opnieuw automatisch zoeken
        </Button>
      </Section>

      <Section title="Aanpassen">
        <Choice<CutoutTool>
          label="Wat wilt u doen?"
          help="Cirkels: versleep de cirkels om de iris en de pupil. Penseel: verf over een ooglid of wimpers om ze weg te halen. Verschuiven: sleep het beeld naar een andere plek zonder iets te veranderen."
          value={activeTool}
          options={[
            { value: 'geometry', label: 'Cirkels' },
            { value: 'mask', label: 'Penseel' },
            { value: 'pan', label: 'Verschuiven' },
          ]}
          onChange={(v) => setUi({ tool: v as ToolId })}
        />
        {activeTool === 'geometry' && (
          <Note>Sleep aan het midden om een cirkel te verplaatsen: de ring is van de buitenste cirkel, de stip van de binnenste. Sleep aan een bolletje op de rand om een cirkel groter of kleiner te maken.</Note>
        )}
        {activeTool === 'mask' && (
          <>
            <Choice
              label="Het penseel"
              help="Verbergen: wat u verft wordt weggehaald (rood). Weer tonen: wat u verft komt terug, bijvoorbeeld als er te veel is weggehaald."
              value={brush.mode}
              options={[
                { value: 'add', label: 'Verbergen' },
                { value: 'erase', label: 'Weer tonen' },
              ]}
              onChange={(mode) => setUi({ brush: { ...brush, mode } })}
            />
            <Slider
              label="Grootte van het penseel"
              help="Een groot penseel voor een ooglid, een klein penseel voor losse wimpers. De cirkel bij de muis laat de grootte zien."
              value={clamp(brush.size, 5, maxBrush)}
              min={5}
              max={maxBrush}
              step={1}
              history={false}
              onChange={(size) => setUi({ brush: { ...brush, size } })}
            />
            <Slider
              label="Zachtheid van het penseel"
              help="Naar rechts krijgt de penseelstreek een zachte, vloeiende rand. Naar links een scherpe rand."
              value={brush.softness}
              min={0}
              max={1}
              step={0.05}
              defaultValue={0.5}
              format={pct}
              history={false}
              onChange={(softness) => setUi({ brush: { ...brush, softness } })}
            />
            <Button
              wide
              variant="danger"
              disabled={g.maskStrokes.length === 0}
              onClick={() => updateActiveIris((i) => void (i.geometry.maskStrokes = []))}
              help="Haalt alles weg wat u met het penseel heeft geverfd. Met Ongedaan maken krijgt u het terug."
            >
              Penseelstreken wissen
            </Button>
          </>
        )}
        <Toggle label="Masker tonen" help="Laat met een rode waas zien wat wordt weggehaald. Zet dit even uit om de foto zelf goed te bekijken." checked={showMask} onChange={(v) => setUi({ showMask: v })} />
      </Section>

      <Section title="Randen">
        <Slider
          label="Zachte buitenrand"
          help="Laat de buitenrand van de iris zacht uitlopen in plaats van een scherpe snede. Een beetje zacht oogt meestal het mooist."
          value={g.feather}
          min={0}
          max={0.3}
          step={0.01}
          defaultValue={DEFAULT_FEATHER}
          format={pct}
          onChange={(v) => updateActiveIris((i) => void (i.geometry.feather = v))}
        />
        <Slider
          label="Zachte pupilrand"
          help="Laat de rand van de pupil zacht overlopen in de iris."
          value={g.pupilFeather}
          min={0}
          max={0.3}
          step={0.01}
          defaultValue={DEFAULT_PUPIL_FEATHER}
          format={pct}
          onChange={(v) => updateActiveIris((i) => void (i.geometry.pupilFeather = v))}
        />
      </Section>

      <Section advanced title="Meer opties: ovaal en automatisch masker">
        <Note>Is het oog een beetje van opzij gefotografeerd, dan is de iris op de foto niet rond maar ovaal. Hier stelt u breedte, hoogte en draaiing apart in. In het werkvenster verandert een bolletje dan alleen de breedte of alleen de hoogte.</Note>
        <EllipseFields which="iris" name="iris" maxSize={Math.round(maxDim * 1.2)} />
        <EllipseFields which="pupil" name="pupil" maxSize={Math.round(maxDim * 0.8)} />
        <Button
          wide
          disabled={!oval}
          onClick={() =>
            updateActiveIris((i) => {
              for (const e of [i.geometry.iris, i.geometry.pupil]) {
                const r = (e.rx + e.ry) / 2
                e.rx = r
                e.ry = r
                e.rotation = 0
              }
              i.geometry.autoDetected = false
            })
          }
          help="Maakt van beide ovalen weer gewone, ronde cirkels."
        >
          Weer rond maken
        </Button>
        <Button
          wide
          disabled={!g.autoMaskId}
          onClick={() => updateActiveIris((i) => void (i.geometry.autoMaskId = undefined))}
          help="Het programma haalt oogleden en wimpers zelf al weg. Klopt dat niet, dan zet u het hiermee uit en verft u zelf met het penseel. Met Opnieuw automatisch zoeken komt het terug."
        >
          Automatisch gevonden ooglid weghalen
        </Button>
      </Section>

      <NextStepButton to="enhance" label="Verder naar stap 3: Verbeteren" />
    </>
  )
}

export function CutoutPanel() {
  return (
    <NeedsIris>
      <CutoutControls />
    </NeedsIris>
  )
}
