// De schil van de app: bovenbalk, stappenbalk, irislijst, werkvenster en het
// paneel van de actieve stap. Eigendom van de hoofdsessie.

import { useEffect, useState } from 'react'
import { useStore } from './core/store'
import { importFiles } from './io'
import { CanvasStage } from './ui/CanvasStage'
import { HelpDialog } from './ui/HelpDialog'
import { IrisList } from './ui/IrisList'
import { STEPS, getStep } from './ui/steps'
import { Tour, tourSeen } from './ui/Tour'
import { UpdateButton } from './ui/UpdateButton'

function TopBar({ onHelp }: { onHelp: () => void }) {
  const canUndo = useStore((s) => s.past.length > 0)
  const canRedo = useStore((s) => s.future.length > 0)
  const showHelp = useStore((s) => s.ui.showHelp)
  const { undo, redo, setUi } = useStore.getState()
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        Iris Studio
      </div>
      <div className="topbar-actions">
        <button type="button" className="btn btn-quiet" disabled={!canUndo} onClick={undo} title="De laatste wijziging terugdraaien (Ctrl+Z)">
          ↶ Ongedaan maken
        </button>
        <button type="button" className="btn btn-quiet" disabled={!canRedo} onClick={redo} title="De teruggedraaide wijziging opnieuw doen (Ctrl+Y)">
          ↷ Opnieuw
        </button>
        <label className="topbar-toggle" title="Toon bij elke optie een korte uitleg">
          <input type="checkbox" checked={showHelp} onChange={(e) => setUi({ showHelp: e.target.checked })} />
          Uitleg bij opties
        </label>
        <button type="button" className="btn btn-secondary" onClick={onHelp}>
          ? Hulp
        </button>
        <UpdateButton />
      </div>
    </header>
  )
}

function StepBar() {
  const step = useStore((s) => s.ui.step)
  const fitRequest = useStore((s) => s.ui.fitRequest)
  const setUi = useStore((s) => s.setUi)
  return (
    <nav className="stepbar" aria-label="Stappen">
      {STEPS.map((s) => (
        <button key={s.id} type="button" className={`step${s.id === step ? ' is-active' : ''}`} aria-current={s.id === step ? 'step' : undefined} onClick={() => setUi({ step: s.id, fitRequest: fitRequest + 1, compare: false })}>
          <span className="step-num">{s.number}</span>
          <span className="step-label">{s.label}</span>
        </button>
      ))}
    </nav>
  )
}

function StepPanel() {
  const stepId = useStore((s) => s.ui.step)
  const showHelp = useStore((s) => s.ui.showHelp)
  const step = getStep(stepId)
  const Panel = step.Panel
  return (
    <aside className="panel" aria-label={step.label}>
      <div className="panel-head">
        <h2>
          <span className="step-num">{step.number}</span> {step.label}
        </h2>
        <p className="panel-intro">{step.intro}</p>
        {showHelp && (
          <details className="howto" open>
            <summary>Zo werkt het</summary>
            <ol>
              {step.howTo.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
          </details>
        )}
      </div>
      <div className="panel-body" key={step.id}>
        <Panel />
      </div>
    </aside>
  )
}

function BusyOverlay() {
  const busy = useStore((s) => s.ui.busy)
  if (!busy) return null
  return (
    <div className="busy" role="status" aria-live="polite">
      <div className="busy-card">
        <p>{busy.label}</p>
        <progress value={busy.progress ?? undefined} max={1} />
        <p className="busy-sub">Even geduld…</p>
      </div>
    </div>
  )
}

function ErrorToast() {
  const error = useStore((s) => s.ui.error)
  if (!error) return null
  return (
    <div className="toast" role="alert">
      <p>{error}</p>
      <button type="button" className="btn btn-secondary" onClick={() => useStore.getState().setUi({ error: null })}>
        Sluiten
      </button>
    </div>
  )
}

export default function App() {
  const [helpOpen, setHelpOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [tourOpen, setTourOpen] = useState(() => !tourSeen())

  // Sneltoetsen voor ongedaan maken / opnieuw.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && (t as HTMLInputElement).type !== 'range') return
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault()
        useStore.getState().undo()
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault()
        useStore.getState().redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Foto's overal in het venster kunnen laten vallen.
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const files = [...e.dataTransfer.files]
    if (files.length) void importFiles(files)
  }

  return (
    <div
      className="app"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragOver(true)
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false)
      }}
      onDrop={onDrop}
    >
      <TopBar onHelp={() => setHelpOpen(true)} />
      <StepBar />
      <main className="workspace">
        <IrisList />
        <CanvasStage />
        <StepPanel />
      </main>
      {dragOver && (
        <div className="dropzone">
          <p>Laat de foto's hier los om ze te openen</p>
        </div>
      )}
      <BusyOverlay />
      <ErrorToast />
      {helpOpen && (
        <HelpDialog
          onClose={() => setHelpOpen(false)}
          onStartTour={() => {
            setHelpOpen(false)
            setTourOpen(true)
          }}
        />
      )}
      {tourOpen && <Tour onClose={() => setTourOpen(false)} />}
    </div>
  )
}
