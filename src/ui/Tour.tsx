// De rondleiding: wijst een voor een de delen van het scherm aan met een korte
// uitleg. Start vanzelf bij het eerste gebruik en is opnieuw te starten vanuit
// het hulpvenster. Eigendom van de hoofdsessie.

import { useEffect, useLayoutEffect, useState } from 'react'

const DONE_KEY = 'iris-studio-rondleiding-gezien'

interface TourStop {
  /** CSS-selector van het deel dat wordt aangewezen; leeg = midden op het scherm. */
  selector?: string
  title: string
  text: string
}

const STOPS: TourStop[] = [
  {
    title: 'Welkom bij Iris Studio',
    text: 'Met dit programma maakt u van een foto van een oog een afdruk voor aan de muur. Deze korte rondleiding laat zien waar alles staat. Het duurt een minuut.',
  },
  {
    selector: '.stepbar',
    title: 'De zes stappen',
    text: 'U werkt van links naar rechts: foto openen, iris uitsnijden, verbeteren, omgeving kiezen, de afdruk indelen en opslaan. Klik op een stap om erheen te gaan. U kunt altijd terug naar een eerdere stap.',
  },
  {
    selector: '.irislist',
    title: "Uw foto's",
    text: "Hier staan de foto's die u heeft geopend. Klik op een foto om daarmee te werken. De foto met de gekleurde rand is de foto waar u nu mee bezig bent.",
  },
  {
    selector: '.stage',
    title: 'Het werkvenster',
    text: 'Hier ziet u de foto of de afdruk. Draai aan het muiswiel om in en uit te zoomen. Houd de muisknop ingedrukt op een lege plek en beweeg om het beeld te verschuiven. Met de knop "Passend" rechtsonder ziet u weer het hele beeld.',
  },
  {
    selector: '.panel',
    title: 'De opties',
    text: 'Rechts staan de opties van de stap waarin u bezig bent. Bovenaan leest u bij "Zo werkt het" wat u moet doen. Onder elke optie staat wat die doet. Opties die u zelden nodig heeft staan onder "Meer opties". Helemaal onderaan staat de knop naar de volgende stap.',
  },
  {
    selector: '.topbar-actions',
    title: 'Ongedaan maken en hulp',
    text: 'Iets fout gedaan? Klik op "Ongedaan maken", zo vaak als nodig. Er kan dus niets misgaan. Vindt u de uitleg onder de opties te veel, zet dan "Uitleg bij opties" uit. Met "Hulp" leest u alles nog eens na.',
  },
  {
    title: 'U kunt beginnen',
    text: 'Begin bij stap 1 en open een foto. Wilt u eerst oefenen? Klik dan in stap 1 op "Voorbeeldfoto laden": u krijgt een foto van een oog om alles mee uit te proberen.',
  },
]

export function tourSeen(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === '1'
  } catch {
    return true
  }
}

function markSeen() {
  try {
    localStorage.setItem(DONE_KEY, '1')
  } catch {
    // Geen opslag beschikbaar: de rondleiding start dan de volgende keer opnieuw.
  }
}

export function Tour({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const stop = STOPS[index]
  const last = index === STOPS.length - 1

  useLayoutEffect(() => {
    const measure = () => {
      const el = stop.selector ? document.querySelector(stop.selector) : null
      setRect(el ? el.getBoundingClientRect() : null)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [stop.selector])

  const close = () => {
    markSeen()
    onClose()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowRight' || e.key === 'Enter') setIndex((i) => Math.min(STOPS.length - 1, i + 1))
      if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // eslint-disable-line

  // Plaats de kaart naast het aangewezen deel, binnen het venster.
  const cardW = 440
  const vw = window.innerWidth
  const vh = window.innerHeight
  let cardStyle: React.CSSProperties
  if (!rect) {
    cardStyle = { left: (vw - cardW) / 2, top: vh * 0.28 }
  } else {
    const roomRight = vw - rect.right
    const roomLeft = rect.left
    const roomBelow = vh - rect.bottom
    if (roomBelow > 300) {
      cardStyle = { left: Math.min(vw - cardW - 16, Math.max(16, rect.left + rect.width / 2 - cardW / 2)), top: rect.bottom + 16 }
    } else if (roomRight > cardW + 32) {
      cardStyle = { left: rect.right + 16, top: Math.max(16, Math.min(vh - 320, rect.top + 24)) }
    } else if (roomLeft > cardW + 32) {
      cardStyle = { left: rect.left - cardW - 16, top: Math.max(16, Math.min(vh - 320, rect.top + 24)) }
    } else {
      cardStyle = { left: (vw - cardW) / 2, top: Math.max(16, vh / 2 - 140) }
    }
  }

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label="Rondleiding">
      {rect ? (
        <div className="tour-spot" style={{ left: rect.left - 4, top: rect.top - 4, width: rect.width + 8, height: rect.height + 8 }} />
      ) : (
        <div className="tour-dim" />
      )}
      <div className="tour-card" style={{ ...cardStyle, width: cardW }}>
        <p className="tour-count">
          {index + 1} van {STOPS.length}
        </p>
        <h2>{stop.title}</h2>
        <p>{stop.text}</p>
        <div className="tour-actions">
          <button type="button" className="btn btn-quiet" onClick={close}>
            Rondleiding sluiten
          </button>
          <span className="tour-spacer" />
          {index > 0 && (
            <button type="button" className="btn btn-secondary" onClick={() => setIndex(index - 1)}>
              ← Vorige
            </button>
          )}
          <button type="button" className="btn btn-primary" autoFocus onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? 'Beginnen' : 'Volgende →'}
          </button>
        </div>
      </div>
    </div>
  )
}
