// Stap 1: foto's openen.

import { useRef } from 'react'
import { showError, useActiveIris, useStore, withBusy } from '../../core/store'
import demoPhotoUrl from '../../demo/voorbeeld.jpg?url'
import { ACCEPTED_EXTENSIONS, decodeFile, importFiles, importRaster } from '../../io'
import { StackPanel } from '../../stack/StackPanel'
import { Button, NextStepButton, Note, Section, TextField } from '../controls'
import './ioSteps.css'

/** Geef de browser even de tijd om de voortgangsbalk te tonen. */
const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 30))

async function loadDemoPhoto() {
  try {
    await withBusy('De voorbeeldfoto wordt geladen…', async () => {
      await nextTick()
      const count = useStore.getState().project.photos.filter((p) => p.source === 'demo').length
      // Een echte, scherpe foto van een oog (vrij te gebruiken, zie src/demo/LEESMIJ.md).
      const blob = await (await fetch(demoPhotoUrl)).blob()
      const { raster } = await decodeFile(new File([blob], 'voorbeeld.jpg', { type: 'image/jpeg' }))
      await importRaster(raster, { name: `Voorbeeldoog ${count + 1}`, width: raster.width, height: raster.height, bitDepth: 16, source: 'demo' })
    })
  } catch (err) {
    console.error('Voorbeeldfoto laden mislukt:', err)
    showError('De voorbeeldfoto kon niet worden geladen. Probeer het opnieuw.')
  }
}

function ActivePhoto() {
  const iris = useActiveIris()
  const count = useStore((s) => s.project.irises.length)
  const photo = useStore((s) => s.project.photos.find((p) => p.id === iris?.photoId))
  if (!iris) return null

  const details = photo ? [`${photo.width} x ${photo.height} beeldpunten`, photo.camera, photo.iso ? `ISO ${photo.iso}` : undefined].filter(Boolean).join(' · ') : ''
  const remove = () => {
    if (window.confirm(`Wilt u "${iris.name}" uit het project halen?\n\nHet fotobestand op uw computer blijft gewoon bestaan.`)) useStore.getState().removeIris(iris.id)
  }
  return (
    <Section title="Gekozen foto">
      {count > 1 && <Note>Klik links in de lijst op een andere foto om die een naam te geven of weg te halen.</Note>}
      <TextField
        label="Naam"
        help="Geef de foto een naam waaraan u hem herkent, bijvoorbeeld 'Anna links'. De naam staat in de lijst links."
        value={iris.name}
        placeholder="Bijvoorbeeld: Anna links"
        onChange={(name) =>
          useStore.getState().update((p) => {
            const item = p.irises.find((i) => i.id === iris.id)
            if (item) item.name = name
          })
        }
      />
      {details && <Note>{details}</Note>}
      <Button variant="danger" help="Haalt deze foto uit het project. Het bestand op uw computer blijft bestaan." onClick={remove}>
        Deze foto weghalen
      </Button>
    </Section>
  )
}

export function ImportPanel() {
  const count = useStore((s) => s.project.irises.length)
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <>
      <Section>
        <input
          ref={inputRef}
          className="io-file-input"
          type="file"
          multiple
          accept={ACCEPTED_EXTENSIONS.join(',')}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])]
            e.target.value = '' // zodat dezelfde foto daarna nog eens gekozen kan worden
            if (files.length) void importFiles(files)
          }}
        />
        <Button variant="primary" wide help="Kies een of meer foto's van uw computer. Het programma opent JPEG, PNG, TIFF en Canon RAW (.CR2). U kunt meerdere foto's tegelijk kiezen door Ctrl ingedrukt te houden." onClick={() => inputRef.current?.click()}>
          {count > 0 ? "Nog meer foto's kiezen" : "Foto's kiezen"}
        </Button>
        <Button wide help="Nog geen eigen foto bij de hand? Hiermee laadt u een foto van een oog om het programma uit te proberen." onClick={() => void loadDemoPhoto()}>
          Voorbeeldfoto laden
        </Button>
        {count === 0 && <Note>Uw foto's blijven op deze computer. Er wordt niets naar het internet gestuurd.</Note>}
      </Section>

      <ActivePhoto />

      <Section advanced title="Meer opties: meerdere foto's samenvoegen tot een scherp beeld">
        <StackPanel />
      </Section>

      {count > 0 && <NextStepButton to="cutout" label="Verder naar stap 2: Iris uitsnijden" />}
    </>
  )
}
