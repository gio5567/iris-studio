// De knop "Bijwerken" in de bovenbalk en het venster dat erbij hoort. Alleen
// zichtbaar in het Windows-programma (window.irisDesktop bestaat); in de
// browser is er geen knop. Er wordt nooit vanzelf gecontroleerd: alleen als de
// gebruiker op de knop klikt.

import { useCallback, useEffect, useRef, useState } from 'react'
import { getDesktop, type IrisDesktop, type UpdateCheck } from '../core/desktop'
import './UpdateButton.css'

type Phase =
  | { kind: 'controleren' }
  | { kind: 'uitkomst'; check: UpdateCheck }
  | { kind: 'ophalen'; fraction: number }
  | { kind: 'gestart' }
  | { kind: 'niet-gelukt' }

export function UpdateButton() {
  // Bij elke render opnieuw gelezen, zodat de knop klopt met de omgeving.
  const desktop = getDesktop()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Na het sluiten gaat de focus terug naar de knop.
  const onClose = useCallback(() => {
    setOpen(false)
    buttonRef.current?.focus()
  }, [])
  if (!desktop) return null
  return (
    <>
      <button type="button" className="btn btn-secondary" ref={buttonRef} onClick={() => setOpen(true)} title="Kijken of er een nieuwe versie van Iris Studio is">
        Bijwerken
      </button>
      {open && <UpdateDialog desktop={desktop} onClose={onClose} />}
    </>
  )
}

function UpdateDialog({ desktop, onClose }: { desktop: IrisDesktop; onClose: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'controleren' })
  const dialogRef = useRef<HTMLDivElement>(null)
  // Volgnummer: een antwoord van een eerdere poging of een gesloten venster telt niet meer.
  const run = useRef(0)

  const check = useCallback(() => {
    const id = ++run.current
    setPhase({ kind: 'controleren' })
    let result: Promise<UpdateCheck>
    try {
      result = desktop.checkForUpdate()
    } catch {
      result = Promise.resolve({ status: 'mislukt', current: desktop.version })
    }
    result
      .catch((): UpdateCheck => ({ status: 'mislukt', current: desktop.version }))
      .then((c) => {
        if (run.current === id) setPhase({ kind: 'uitkomst', check: c })
      })
  }, [desktop])

  useEffect(() => {
    check()
    return () => {
      run.current++
    }
  }, [check])

  const install = () => {
    const id = ++run.current
    setPhase({ kind: 'ophalen', fraction: 0 })
    const onProgress = (f: number) => {
      if (run.current !== id) return
      const fraction = Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : 0
      setPhase((p) => (p.kind === 'ophalen' ? { kind: 'ophalen', fraction } : p))
    }
    let result: Promise<boolean>
    try {
      result = desktop.installUpdate(onProgress)
    } catch {
      result = Promise.resolve(false)
    }
    result
      .catch(() => false)
      .then((ok) => {
        if (run.current === id) setPhase({ kind: ok === true ? 'gestart' : 'niet-gelukt' })
      })
  }

  // Tijdens het ophalen kan het venster niet dicht.
  const busy = phase.kind === 'ophalen'
  const close = () => {
    if (!busy) onClose()
  }

  // Escape sluit; Tab blijft binnen het venster.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (!busy) onClose()
        return
      }
      if (e.key !== 'Tab') return
      const box = dialogRef.current
      if (!box) return
      const items = [...box.querySelectorAll<HTMLElement>('button:not(:disabled)')]
      if (items.length === 0) {
        e.preventDefault()
        box.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!box.contains(active) || active === box) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      } else if (e.shiftKey && active === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onClose])

  // Focus in het venster: op de belangrijkste knop van dit moment, anders op het venster zelf.
  const focusKey = phase.kind === 'uitkomst' ? `uitkomst-${phase.check.status}` : phase.kind
  useEffect(() => {
    const box = dialogRef.current
    if (!box) return
    const target = box.querySelector<HTMLElement>('[data-autofocus]') ?? box
    target.focus()
  }, [focusKey])

  const percent = phase.kind === 'ophalen' ? Math.round(phase.fraction * 100) : 0

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-title" tabIndex={-1} ref={dialogRef}>
        <header className="dialog-head">
          <h2 id="update-title">Iris Studio bijwerken</h2>
        </header>
        <div className="dialog-body update-body" aria-live="polite">
          {phase.kind === 'controleren' && (
            <>
              <p className="update-lead">Even kijken of er een nieuwe versie is…</p>
              <progress className="update-progress" aria-label="Bezig met controleren" />
            </>
          )}

          {phase.kind === 'uitkomst' && phase.check.status === 'actueel' && (
            <>
              <p className="update-lead">U hebt de nieuwste versie (versie {phase.check.current}).</p>
              <div className="update-actions">
                <button type="button" className="btn btn-primary update-btn" data-autofocus onClick={close}>
                  Sluiten
                </button>
              </div>
            </>
          )}

          {phase.kind === 'uitkomst' && phase.check.status === 'beschikbaar' && (
            <>
              <p className="update-lead">
                Er is een nieuwe versie: {phase.check.latest} (u hebt nu {phase.check.current}).
              </p>
              {phase.check.notes.trim() !== '' && (
                <section className="update-notes">
                  <h3>Wat is er nieuw</h3>
                  <p>{phase.check.notes.trim()}</p>
                </section>
              )}
              <p className="update-warning" role="note">
                Sla eerst uw werk op. Het programma sluit en start daarna vanzelf opnieuw.
              </p>
              <div className="update-actions">
                <button type="button" className="btn btn-primary update-btn update-btn-main" data-autofocus onClick={install}>
                  Nu bijwerken
                </button>
                <button type="button" className="btn btn-secondary update-btn" onClick={close}>
                  Later
                </button>
              </div>
            </>
          )}

          {phase.kind === 'uitkomst' && phase.check.status === 'mislukt' && (
            <>
              <p className="update-lead">Controleren is niet gelukt. Is de computer verbonden met internet?</p>
              <div className="update-actions">
                <button type="button" className="btn btn-primary update-btn" data-autofocus onClick={check}>
                  Opnieuw proberen
                </button>
                <button type="button" className="btn btn-secondary update-btn" onClick={close}>
                  Sluiten
                </button>
              </div>
            </>
          )}

          {phase.kind === 'ophalen' && (
            <>
              <p className="update-lead">De nieuwe versie wordt opgehaald…</p>
              <div className="update-progress-row">
                <progress className="update-progress" value={phase.fraction} max={1} aria-label="Voortgang van het ophalen" />
                <span className="update-percent">{percent}%</span>
              </div>
              <p className="update-sub">Even geduld. Sluit het programma niet af.</p>
              <div className="update-actions">
                <button type="button" className="btn btn-primary update-btn update-btn-main" disabled>
                  Nu bijwerken
                </button>
                <button type="button" className="btn btn-secondary update-btn" disabled>
                  Later
                </button>
              </div>
            </>
          )}

          {phase.kind === 'gestart' && (
            <>
              <p className="update-lead">De installatie start. Het programma sluit zo vanzelf.</p>
              <div className="update-actions">
                <button type="button" className="btn btn-secondary update-btn" onClick={close}>
                  Sluiten
                </button>
              </div>
            </>
          )}

          {phase.kind === 'niet-gelukt' && (
            <>
              <p className="update-lead">Bijwerken is niet gelukt. Probeer het later opnieuw.</p>
              <div className="update-actions">
                <button type="button" className="btn btn-primary update-btn" data-autofocus onClick={close}>
                  Sluiten
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
