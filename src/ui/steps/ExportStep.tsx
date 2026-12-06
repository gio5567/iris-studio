// Stap 6: de afbeelding opslaan om te laten printen, en het project bewaren.

import { useEffect, useRef, useState } from 'react'
import { showError, useStore } from '../../core/store'
import type { ExportSettings, Id, Project, Raster } from '../../core/types'
import { IoError, PROJECT_EXTENSION, chooseSaveTarget, encodeRaster, isAbort } from '../../io'
import { EXTENSION } from '../../io/encode'
import { raceAbort, throwIfAborted } from '../../io/errors'
import { FINE_DPI, MIN_SHARP_DPI, exportPixelSize, formatNumber, irisPrintInfos, type IrisPrintInfo } from '../../io/printMath'
import { openProjectFile, saveProjectInteractive, startNewProject } from '../../io/projectActions'
import { safeFileName } from '../../io/save'
import { upscaleRaster } from '../../upscale'
import { Button, ButtonRow, Choice, Field, Note, Section, Slider, TextField, Toggle } from '../controls'
import { PrintSizeField } from '../PrintSizeField'
import { getStageRenderer } from '../stageRenderer'
import './ioSteps.css'

/** Meer beeldpunten dan dit past niet in het geheugen van de browser. */
const MAX_EXPORT_PIXELS = 130_000_000

function setExport(patch: Partial<ExportSettings>) {
  useStore.getState().update((p) => {
    Object.assign(p.exportSettings, patch)
  })
}

interface ExportProgress {
  label: string
  fraction: number | null
}

interface ExportResult {
  fileName: string
  /** Namen van irissen die niet vergroot konden worden. */
  notUpscaled: string[]
}

/**
 * De hele weg van project naar bestand: irissen zo nodig vergroten, de
 * compositie op volle grootte opbouwen, coderen en wegschrijven.
 */
async function runExport(project: Project, write: (blob: Blob) => Promise<void>, signal: AbortSignal, report: (p: ExportProgress) => void): Promise<string[]> {
  const settings = project.exportSettings
  const { widthPx, heightPx } = exportPixelSize(project.composition, settings.dpi)
  let renderer
  try {
    renderer = getStageRenderer()
  } catch (cause) {
    throw new IoError('Het beeld is nog niet klaar om op te slaan. Wacht een paar tellen en probeer het opnieuw.', { cause })
  }

  // 1. Irissen vergroten die te klein zijn voor dit formaat.
  const overrides = new Map<Id, Raster>()
  const notUpscaled: string[] = []
  const toUpscale = settings.upscale === 'auto' ? irisPrintInfos(project, settings.dpi).filter((i) => i.needsUpscale) : []
  const upscaleShare = toUpscale.length ? 0.4 : 0
  for (let i = 0; i < toUpscale.length; i++) {
    const info = toUpscale[i]
    throwIfAborted(signal)
    const base = (i / toUpscale.length) * upscaleShare
    const label = `"${info.name}" wordt vergroot voor dit formaat…`
    report({ label, fraction: base })
    try {
      const developed = await raceAbort(renderer.renderDevelopedIris(project, info.irisId), signal)
      throwIfAborted(signal)
      const bigger = await raceAbort(
        upscaleRaster(developed, info.neededSize, info.neededSize, {
          signal,
          onProgress: (f) => report({ label, fraction: base + (f / toUpscale.length) * upscaleShare }),
        }),
        signal,
      )
      overrides.set(info.irisId, bigger)
    } catch (err) {
      if (isAbort(err) || signal.aborted) throw err
      // Vergroten is een extraatje: lukt het niet, dan slaan we op zonder.
      console.error(`Vergroten van ${info.name} mislukt:`, err)
      notUpscaled.push(info.name)
    }
  }

  // 2. De compositie op volle grootte opbouwen.
  throwIfAborted(signal)
  const renderShare = 0.4
  report({ label: 'De afbeelding wordt opgebouwd…', fraction: upscaleShare })
  const raster = await raceAbort(
    renderer.renderComposition({
      project,
      widthPx,
      heightPx,
      developedOverrides: overrides.size ? overrides : undefined,
      signal,
      onProgress: (f) => report({ label: 'De afbeelding wordt opgebouwd…', fraction: upscaleShare + f * renderShare }),
    }),
    signal,
  )
  overrides.clear()
  throwIfAborted(signal)

  // 3. Coderen en wegschrijven.
  const encodeStart = upscaleShare + renderShare
  report({ label: 'Het bestand wordt gemaakt…', fraction: encodeStart })
  const blob = await encodeRaster(raster, settings, {
    signal,
    inWorker: true,
    onProgress: (f) => report({ label: 'Het bestand wordt gemaakt…', fraction: encodeStart + f * (1 - encodeStart) * 0.95 }),
  })
  throwIfAborted(signal)
  report({ label: 'Het bestand wordt opgeslagen…', fraction: 0.98 })
  await write(blob)
  return notUpscaled
}

function sharpnessText(info: IrisPrintInfo, upscale: boolean): { tone: 'success' | 'info' | 'warning'; text: string } {
  const head = `${info.name}: ${formatNumber(info.diameterCm, 1)} cm groot op de afdruk, ${formatNumber(info.dpi)} beeldpunten per inch.`
  if (info.sharpness === 'fine') return { tone: 'success', text: `${head} Haarscherp, ook van dichtbij.` }
  if (info.sharpness === 'good') return { tone: 'info', text: `${head} Goed. Vanaf ${FINE_DPI} is de afdruk ook van heel dichtbij haarscherp.` }
  if (upscale) {
    return {
      tone: 'warning',
      text: `${head} Dat is minder dan ${MIN_SHARP_DPI}: de foto heeft te weinig beeldpunten voor dit formaat. Het programma vergroot de iris bij het opslaan zo goed mogelijk, maar van dichtbij blijft hij wat zacht. Voor een scherpere afdruk kiest u een kleiner printformaat of maakt u de iris kleiner op het doek.`,
    }
  }
  return {
    tone: 'warning',
    text: `${head} Dat is minder dan ${MIN_SHARP_DPI}: de afdruk wordt zichtbaar onscherp. Kies een kleiner printformaat, maak de iris kleiner op het doek, of zet bij "Meer opties" het automatisch vergroten aan.`,
  }
}

function megapixels(widthPx: number, heightPx: number): string {
  return formatNumber((widthPx * heightPx) / 1_000_000, 1)
}

export function ExportPanel() {
  const project = useStore((s) => s.project)
  const settings = project.exportSettings
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const [result, setResult] = useState<ExportResult | null>(null)
  const [projectSaved, setProjectSaved] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const openRef = useRef<HTMLInputElement>(null)

  // Verlaat de gebruiker de stap tijdens het opslaan, dan stopt het opslaan.
  useEffect(() => () => abortRef.current?.abort(), [])

  const { widthPx, heightPx } = exportPixelSize(project.composition, settings.dpi)
  const infos = irisPrintInfos(project, settings.dpi)
  const tooBig = widthPx * heightPx > MAX_EXPORT_PIXELS
  const hasIris = project.irises.length > 0
  const canExport = hasIris && infos.length > 0 && !tooBig && !progress

  const startExport = async () => {
    if (abortRef.current) return
    const current = useStore.getState().project
    const comp = current.composition
    const fileName = `${safeFileName(current.name, 'Iris')} ${formatNumber(comp.widthCm, 1)}x${formatNumber(comp.heightCm, 1)}cm${EXTENSION[current.exportSettings.format]}`
    setResult(null)
    // Eerst vragen waar het bestand moet komen: dat mag alleen direct na de klik.
    const target = await chooseSaveTarget(fileName)
    if (!target) return
    const controller = new AbortController()
    abortRef.current = controller
    setProgress({ label: 'Het opslaan wordt voorbereid…', fraction: null })
    try {
      const notUpscaled = await runExport(current, target.write, controller.signal, setProgress)
      setResult({ fileName: target.name, notUpscaled })
    } catch (err) {
      await target.discard()
      if (!(isAbort(err) || controller.signal.aborted)) {
        console.error('Opslaan mislukt:', err)
        showError(
          err instanceof IoError
            ? err.message
            : 'De afbeelding kon niet worden opgeslagen. Mogelijk is het bestand te groot voor het geheugen van de computer. Kies een kleiner printformaat of minder punten per inch en probeer het opnieuw.',
        )
      }
    } finally {
      abortRef.current = null
      setProgress(null)
    }
  }

  return (
    <>
      <Section title="De afdruk">
        <PrintSizeField />
        <Choice
          label="Soort bestand"
          help="PNG: de beste kwaliteit, een groot bestand. JPEG: een kleiner bestand dat elk fotolab aanneemt en dat u kunt mailen. TIFF: vraagt een drukker of vaklab soms. Twijfelt u, kies dan JPEG voor een fotolab en PNG om zelf te bewaren."
          value={settings.format}
          options={[
            { value: 'png', label: 'PNG' },
            { value: 'jpeg', label: 'JPEG' },
            { value: 'tiff', label: 'TIFF' },
          ]}
          onChange={(format) => setExport({ format })}
        />
        {settings.format === 'jpeg' && (
          <Slider
            label="Kwaliteit"
            help="Hoe hoger, hoe mooier en hoe groter het bestand. Voor een afdruk is 90 of hoger aan te raden."
            value={settings.quality}
            min={50}
            max={100}
            step={1}
            defaultValue={95}
            onChange={(quality) => setExport({ quality })}
          />
        )}
        <Field label="Grootte van het bestand" help="Zoveel beeldpunten krijgt het bestand, bij het gekozen printformaat en het aantal punten per inch (zie Meer opties). Dit hoeft u alleen te weten als de drukker ernaar vraagt.">
          <p className="io-readout">
            {widthPx} x {heightPx} beeldpunten ({megapixels(widthPx, heightPx)} miljoen)
          </p>
        </Field>
        {tooBig && <Note tone="warning">Dit bestand wordt te groot voor de computer. Kies een kleiner printformaat, of zet bij "Meer opties" het aantal punten per inch lager.</Note>}
      </Section>

      <Section title="Scherpte op dit formaat">
        {!hasIris && <Note>Er is nog geen foto geopend. Ga eerst naar stap 1.</Note>}
        {hasIris && infos.length === 0 && <Note tone="warning">Er staat nog geen iris op het doek. Ga naar stap 5 (Compositie) en kies een indeling.</Note>}
        {infos.length > 0 && (
          <Field label="Is de foto scherp genoeg?" help={`Hoe groter u een iris afdrukt, hoe meer beeldpunten de foto moet hebben. Het getal zegt hoeveel beeldpunten van uw foto er op elke inch (2,54 cm) papier komen. Vanaf ${MIN_SHARP_DPI} is het goed, vanaf ${FINE_DPI} haarscherp.`}>
            <div className="io-sharpness">
              {infos.map((info) => {
                const s = sharpnessText(info, settings.upscale === 'auto')
                return (
                  <Note key={info.irisId} tone={s.tone}>
                    {s.text}
                  </Note>
                )
              })}
            </div>
          </Field>
        )}
      </Section>

      <Section>
        <Button variant="primary" wide disabled={!canExport} help="Maakt het bestand voor de drukker of het fotolab. U kiest zelf waar het op de computer komt te staan. Bij een groot formaat kan dit een paar minuten duren." onClick={() => void startExport()}>
          Afbeelding opslaan
        </Button>
        {result && (
          <Note tone="success">
            Klaar. De afbeelding is opgeslagen als "{result.fileName}".
          </Note>
        )}
        {result && result.notUpscaled.length > 0 && <Note tone="warning">Het vergroten van {result.notUpscaled.join(' en ')} is niet gelukt. De afbeelding is opgeslagen zonder vergroting en kan daardoor wat zachter zijn.</Note>}
      </Section>

      <Section advanced>
        <Slider
          label="Punten per inch (dpi)"
          help="Hoe fijn het bestand is. 300 is de gangbare waarde voor drukwerk en fotolabs: verander dit alleen als de drukker om een andere waarde vraagt. Lager geeft een kleiner bestand."
          value={settings.dpi}
          min={100}
          max={600}
          step={10}
          defaultValue={300}
          onChange={(dpi) => setExport({ dpi })}
        />
        <Toggle
          label="Irissen automatisch vergroten"
          help="Heeft de foto te weinig beeldpunten voor het gekozen formaat, dan vergroot het programma de iris bij het opslaan en houdt het de fijne lijntjes zo scherp mogelijk. Laat dit aan staan, tenzij het resultaat u niet bevalt."
          checked={settings.upscale === 'auto'}
          onChange={(on) => setExport({ upscale: on ? 'auto' : 'off' })}
        />
        <Toggle
          label="Extra kleurdiepte (16 bit)"
          help="Bewaart meer kleurtinten, voor wie het bestand later nog verder wil bewerken. Het bestand wordt twee keer zo groot en niet elk fotolab kan ermee overweg. Alleen bij PNG en TIFF."
          checked={settings.sixteenBit && settings.format !== 'jpeg'}
          disabled={settings.format === 'jpeg'}
          onChange={(sixteenBit) => setExport({ sixteenBit })}
        />
      </Section>

      <Section title="Het project">
        <TextField
          label="Naam van het project"
          help="Onder deze naam worden het project en de afbeelding opgeslagen, bijvoorbeeld de naam van de klant."
          value={project.name}
          placeholder="Bijvoorbeeld: Familie Jansen"
          onChange={(name) =>
            useStore.getState().update((p) => {
              p.name = name
            })
          }
        />
        <Button
          wide
          disabled={!!progress}
          help="Bewaart al uw werk in een bestand: de foto's, de uitsnedes en alle instellingen. Daarmee kunt u later verder werken of een andere afdruk maken."
          onClick={() => {
            setProjectSaved(null)
            void saveProjectInteractive().then((name) => setProjectSaved(name))
          }}
        >
          Project bewaren
        </Button>
        {projectSaved && (
          <Note tone="success">
            Het project is bewaard als "{projectSaved}".
          </Note>
        )}
        <input
          ref={openRef}
          className="io-file-input"
          type="file"
          accept={PROJECT_EXTENSION}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) {
              setProjectSaved(null)
              setResult(null)
              void openProjectFile(file)
            }
          }}
        />
        <ButtonRow>
          <Button disabled={!!progress} help="Opent een project dat u eerder hebt bewaard (een bestand dat eindigt op .irisproject)." onClick={() => openRef.current?.click()}>
            Project openen
          </Button>
          <Button
            variant="danger"
            disabled={!!progress}
            help="Begint helemaal opnieuw met een leeg project. Bewaar eerst uw huidige project als u het wilt houden."
            onClick={() => {
              if (startNewProject()) {
                setProjectSaved(null)
                setResult(null)
              }
            }}
          >
            Nieuw project
          </Button>
        </ButtonRow>
      </Section>

      {progress && (
        <div className="busy" role="status" aria-live="polite">
          <div className="busy-card">
            <p>{progress.label}</p>
            <progress value={progress.fraction ?? undefined} max={1} />
            <p className="busy-sub">Even geduld. Bij een groot formaat kan dit een paar minuten duren.</p>
            <div className="io-export-cancel">
              <Button onClick={() => abortRef.current?.abort()}>Annuleren</Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
