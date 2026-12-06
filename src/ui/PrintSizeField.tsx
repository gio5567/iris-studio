// Keuze van het printformaat: een vast formaat uit PRINT_SIZES of een eigen
// formaat in cm. Wijzigt project.composition.widthCm / heightCm.
// Wordt gebruikt in de stappen Compositie en Opslaan.

import { useState } from 'react'
import { useStore } from '../core/store'
import { PRINT_SIZES } from '../core/types'
import { MAX_PRINT_CM, MIN_PRINT_CM, formatNumber, parseCm } from '../io/printMath'
import { Button, Note, Select, TextField, type Option } from './controls'
import './PrintSizeField.css'

function setSize(widthCm: number, heightCm: number) {
  const { update, setUi, ui } = useStore.getState()
  update((p) => {
    p.composition.widthCm = widthCm
    p.composition.heightCm = heightCm
  })
  // Het doek krijgt een andere vorm: opnieuw passend in beeld zetten.
  setUi({ fitRequest: ui.fitRequest + 1 })
}

function CmField({ label, help, value, onCommit }: { label: string; help: string; value: number; onCommit: (v: number) => void }) {
  // Wat de gebruiker aan het typen is; alleen geldige waarden gaan naar het project.
  const [draft, setDraft] = useState<string | null>(null)
  const parsed = draft === null ? value : parseCm(draft)
  // Is de waarde elders gewijzigd (ander formaat gekozen, ongedaan maken), dan vervalt wat er getypt stond.
  const stale = draft !== null && parsed !== null && parsed !== value
  const shown = draft === null || stale ? formatNumber(value, 1) : draft
  return (
    <div>
      <TextField
        label={label}
        help={help}
        value={shown}
        onChange={(text) => {
          setDraft(text)
          const v = parseCm(text)
          if (v !== null && v !== value) onCommit(v)
        }}
      />
      {draft !== null && parsed === null && (
        <Note tone="warning">
          Vul een getal in tussen {MIN_PRINT_CM} en {MAX_PRINT_CM}.
        </Note>
      )}
    </div>
  )
}

export function PrintSizeField() {
  const widthCm = useStore((s) => s.project.composition.widthCm)
  const heightCm = useStore((s) => s.project.composition.heightCm)
  const [customChosen, setCustomChosen] = useState(false)

  const presetIndex = PRINT_SIZES.findIndex((s) => s.widthCm === widthCm && s.heightCm === heightCm)
  const value = customChosen || presetIndex < 0 ? 'custom' : String(presetIndex)
  const options: Option<string>[] = [...PRINT_SIZES.map((s, i) => ({ value: String(i), label: s.label })), { value: 'custom', label: 'Eigen formaat…' }]

  return (
    <>
      <Select
        label="Printformaat"
        help="Hoe groot de afdruk wordt. Kies het formaat dat u bij de drukker of het fotolab bestelt. Staat uw formaat er niet bij, kies dan onderaan de lijst 'Eigen formaat'."
        value={value}
        options={options}
        onChange={(v) => {
          if (v === 'custom') {
            setCustomChosen(true)
            return
          }
          setCustomChosen(false)
          const size = PRINT_SIZES[Number(v)]
          if (size) setSize(size.widthCm, size.heightCm)
        }}
      />
      {value === 'custom' && (
        <>
          <div className="print-size-custom">
            <CmField label="Breedte in cm" help="De breedte van de afdruk in centimeters, bijvoorbeeld 29,7." value={widthCm} onCommit={(v) => setSize(v, heightCm)} />
            <CmField label="Hoogte in cm" help="De hoogte van de afdruk in centimeters, bijvoorbeeld 42." value={heightCm} onCommit={(v) => setSize(widthCm, v)} />
          </div>
          <Button help="Wisselt breedte en hoogte om: van staand naar liggend of andersom." disabled={widthCm === heightCm} onClick={() => setSize(heightCm, widthCm)}>
            Kwartslag draaien (staand ↔ liggend)
          </Button>
        </>
      )}
    </>
  )
}
