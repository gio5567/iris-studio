// Paneel "Reflecties weghalen", bovenaan stap 3.

import { useEffect, useState } from 'react'
import { useActiveIris, useStore } from '../core/store'
import { Button, Note, Section, Slider } from '../ui/controls'
import { clearHeals, healReflectionsAuto, undoLastHeal } from './actions'

/** Een melding hoort bij een iris; bij een andere iris wordt ze niet getoond. */
type Message = { irisId: string; tone: 'info' | 'success' | 'warning'; text: string } | null

export function HealPanel() {
  const iris = useActiveIris()
  const tool = useStore((s) => s.ui.tool)
  const brush = useStore((s) => s.ui.brush)
  const busy = useStore((s) => s.ui.busy !== null)
  const setUi = useStore((s) => s.setUi)
  const [message, setMessage] = useState<Message>(null)

  // Bij het verlaten van deze stap gaat het herstelpenseel weer uit.
  useEffect(() => {
    return () => {
      const { ui, setUi: set } = useStore.getState()
      if (ui.tool === 'heal') set({ tool: 'pan' })
    }
  }, [])

  if (!iris) return null

  const count = iris.healPatches.length
  const healOn = tool === 'heal'
  const irisRadius = (iris.geometry.iris.rx + iris.geometry.iris.ry) / 2
  const maxBrush = Math.max(60, Math.round(irisRadius * 0.6))
  const minBrush = Math.max(4, Math.round(irisRadius * 0.01))
  const brushSize = Math.min(maxBrush, Math.max(minBrush, brush.size))

  const search = async () => {
    setMessage(null)
    const n = await healReflectionsAuto()
    if (n === 0) {
      setMessage({
        irisId: iris.id,
        tone: 'info',
        text: 'Er zijn geen reflecties gevonden. Ziet u er toch een? Zet dan het herstelpenseel aan en verf over de reflectie heen.',
      })
    } else if (n > 0) {
      setMessage({
        irisId: iris.id,
        tone: 'success',
        text: n === 1 ? 'Er is 1 reflectie weggehaald.' : `Er zijn ${n} reflecties weggehaald.`,
      })
    }
  }

  return (
    <Section title="Reflecties weghalen">
      <Button
        variant="primary"
        wide
        disabled={busy}
        onClick={search}
        help="Het programma zoekt zelf de witte vlekken van de lamp of flitser in de iris en vult ze op met irisstructuur uit de omgeving. Dit duurt een paar tellen."
      >
        Reflecties zoeken en weghalen
      </Button>
      {message && message.irisId === iris.id && <Note tone={message.tone}>{message.text}</Note>}

      <Button
        wide
        active={healOn}
        disabled={busy}
        onClick={() => setUi({ tool: healOn ? 'pan' : 'heal' })}
        help="Voor een vlek die het programma niet zelf vindt. Zet het penseel aan en verf in de foto over de vlek heen, iets ruimer dan de vlek zelf. Zodra u de muisknop loslaat, wordt de plek hersteld. Klik nog eens op deze knop om het penseel uit te zetten."
      >
        {healOn ? 'Herstelpenseel staat aan (klik om uit te zetten)' : 'Herstelpenseel aanzetten'}
      </Button>
      {healOn && (
        <Slider
          label="Grootte van het penseel"
          help="Hoe breed het penseel is. Kies het penseel iets breder dan de vlek, dan is één veeg genoeg. De cirkel in de foto laat de grootte zien."
          value={brushSize}
          min={minBrush}
          max={maxBrush}
          step={1}
          history={false}
          format={(v) => `${Math.round(v)}`}
          onChange={(v) => setUi({ brush: { ...useStore.getState().ui.brush, size: v } })}
        />
      )}

      <Note>
        {count === 0
          ? 'Er is in deze foto nog niets hersteld.'
          : count === 1
            ? 'Er is in deze foto 1 plek hersteld.'
            : `Er zijn in deze foto ${count} plekken hersteld.`}
      </Note>
      <Button
        wide
        disabled={busy || count === 0}
        onClick={() => {
          setMessage(null)
          undoLastHeal()
        }}
        help="Haalt het laatste herstel weer weg, zodat de foto op die plek weer is zoals hij was. Handig als het resultaat niet mooi is."
      >
        Laatste herstel ongedaan maken
      </Button>
      <Button
        wide
        variant="danger"
        disabled={busy || count === 0}
        onClick={() => {
          setMessage(null)
          clearHeals()
        }}
        help="Haalt al het herstel in deze foto weg. De reflecties zijn dan weer zichtbaar. Met de knop Ongedaan maken bovenin kunt u dit terugdraaien."
      >
        Alle herstel wissen
      </Button>
    </Section>
  )
}
