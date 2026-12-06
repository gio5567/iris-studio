// Bouwstenen voor alle panelen. Gebruik alleen deze controls, zodat de app
// overal hetzelfde werkt en elke optie een uitlegtekst heeft.
//
// Regels:
// - `help` is verplicht: een of twee zinnen in gewoon Nederlands, in de u-vorm,
//   die zeggen wat de optie doet en wanneer je hem gebruikt.
// - Zet zelden gebruikte opties in <Section advanced> ("Meer opties").

import { useId, useState, type ReactNode } from 'react'
import { useStore } from '../core/store'
import type { StepId } from '../core/types'

// ---------------------------------------------------------------------------

function HelpText({ help, open }: { help: string; open: boolean }) {
  const showHelp = useStore((s) => s.ui.showHelp)
  return (
    <p className="help" hidden={!showHelp && !open}>
      {help}
    </p>
  )
}

function HelpButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const showHelp = useStore((s) => s.ui.showHelp)
  if (showHelp) return null
  return (
    <button type="button" className="help-btn" aria-label="Uitleg" aria-expanded={open} title="Uitleg" onClick={onToggle}>
      ?
    </button>
  )
}

/** Een optie met label, uitleg en een vrij in te vullen bediening. */
export function Field({ label, help, value, children }: { label: string; help: string; value?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="field">
      <div className="field-head">
        <span className="field-label">{label}</span>
        <HelpButton open={open} onToggle={() => setOpen(!open)} />
        {value !== undefined && <span className="field-value">{value}</span>}
      </div>
      {children}
      <HelpText help={help} open={open} />
    </div>
  )
}

// ---------------------------------------------------------------------------

export interface SliderProps {
  label: string
  help: string
  value: number
  min: number
  max: number
  step?: number
  /** Waarde waarnaar dubbelklikken of de knop "terug" de regelaar terugzet. */
  defaultValue?: number
  /** Hoe de waarde wordt getoond, bijvoorbeeld (v) => `${v} %`. */
  format?: (v: number) => string
  onChange: (v: number) => void
  /**
   * false als de wijziging niet in het project (en dus niet in de
   * geschiedenis) hoort, bijvoorbeeld de penseelgrootte. Standaard true.
   */
  history?: boolean
  disabled?: boolean
}

/**
 * Schuifregelaar. Een hele sleepbeweging telt als een stap voor ongedaan
 * maken: de regelaar roept zelf beginGesture/endGesture aan.
 */
export function Slider(p: SliderProps) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const step = p.step ?? 1
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
  const shown = p.format ? p.format(p.value) : p.value.toFixed(decimals)
  const begin = () => p.history !== false && useStore.getState().beginGesture()
  const end = () => p.history !== false && useStore.getState().endGesture()
  const changed = p.defaultValue !== undefined && Math.abs(p.value - p.defaultValue) > step / 2
  return (
    <div className={`field slider${p.disabled ? ' is-disabled' : ''}`}>
      <div className="field-head">
        <label className="field-label" htmlFor={id}>
          {p.label}
        </label>
        <HelpButton open={open} onToggle={() => setOpen(!open)} />
        {changed && (
          <button type="button" className="reset-btn" title="Terug naar de beginwaarde" onClick={() => p.onChange(p.defaultValue!)}>
            terug
          </button>
        )}
        <span className="field-value">{shown}</span>
      </div>
      <input
        id={id}
        type="range"
        min={p.min}
        max={p.max}
        step={step}
        value={p.value}
        disabled={p.disabled}
        onPointerDown={begin}
        onPointerUp={end}
        onPointerCancel={end}
        onBlur={end}
        onDoubleClick={() => p.defaultValue !== undefined && p.onChange(p.defaultValue)}
        onChange={(e) => p.onChange(Number(e.target.value))}
      />
      <HelpText help={p.help} open={open} />
    </div>
  )
}

// ---------------------------------------------------------------------------

export function Toggle({ label, help, checked, onChange, disabled }: { label: string; help: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`field toggle${disabled ? ' is-disabled' : ''}`}>
      <div className="field-head">
        <label className="toggle-label">
          <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          <span className="toggle-track" aria-hidden="true" />
          <span className="field-label">{label}</span>
        </label>
        <HelpButton open={open} onToggle={() => setOpen(!open)} />
      </div>
      <HelpText help={help} open={open} />
    </div>
  )
}

export interface Option<T extends string> {
  value: T
  label: string
}

/** Keuzelijst. */
export function Select<T extends string>({ label, help, value, options, onChange }: { label: string; help: string; value: T; options: Option<T>[]; onChange: (v: T) => void }) {
  return (
    <Field label={label} help={help}>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  )
}

/** Een rij knoppen waarvan er een gekozen is. Voor 2 tot 4 keuzes. */
export function Choice<T extends string>({ label, help, value, options, onChange }: { label: string; help: string; value: T; options: Option<T>[]; onChange: (v: T) => void }) {
  return (
    <Field label={label} help={help}>
      <div className="choice" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'is-active' : ''} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </Field>
  )
}

/** Kleurkiezer voor een '#rrggbb'-kleur. Slepen in de kiezer telt als een stap. */
export function ColorField({ label, help, value, onChange }: { label: string; help: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label} help={help} value={value.toUpperCase()}>
      <input
        type="color"
        value={value}
        onFocus={() => useStore.getState().beginGesture()}
        onBlur={() => useStore.getState().endGesture()}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}

export function TextField({ label, help, value, placeholder, onChange }: { label: string; help: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <Field label={label} help={help}>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onFocus={() => useStore.getState().beginGesture()}
        onBlur={() => useStore.getState().endGesture()}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}

// ---------------------------------------------------------------------------

export interface ButtonProps {
  children: ReactNode
  onClick: () => void
  /** primary = de belangrijkste actie van het paneel (hoogstens een per groep). */
  variant?: 'primary' | 'secondary' | 'danger' | 'quiet'
  /** Uitleg, getoond als tooltip en (als uitleg aan staat) onder de knop. */
  help?: string
  disabled?: boolean
  /** Over de volle breedte van het paneel. */
  wide?: boolean
  active?: boolean
}

export function Button({ children, onClick, variant = 'secondary', help, disabled, wide, active }: ButtonProps) {
  const showHelp = useStore((s) => s.ui.showHelp)
  const btn = (
    <button type="button" className={`btn btn-${variant}${wide ? ' btn-wide' : ''}${active ? ' is-active' : ''}`} title={help} disabled={disabled} onClick={onClick} aria-pressed={active}>
      {children}
    </button>
  )
  if (!help || !wide) return btn
  return (
    <div className="field">
      {btn}
      <p className="help" hidden={!showHelp}>
        {help}
      </p>
    </div>
  )
}

/** Knoppen naast elkaar. */
export function ButtonRow({ children }: { children: ReactNode }) {
  return <div className="btn-row">{children}</div>
}

// ---------------------------------------------------------------------------

/**
 * Een groep opties met een kopje.
 * - `advanced`: wordt een dichtgeklapt blok "Meer opties" (of de gegeven titel).
 * - `collapsible`: in- en uitklapbaar, standaard open.
 */
export function Section({ title, children, advanced, collapsible, defaultOpen }: { title?: string; children: ReactNode; advanced?: boolean; collapsible?: boolean; defaultOpen?: boolean }) {
  if (advanced || collapsible) {
    return (
      <details className={`section${advanced ? ' section-advanced' : ''}`} open={defaultOpen ?? !advanced}>
        <summary>{title ?? 'Meer opties'}</summary>
        <div className="section-body">{children}</div>
      </details>
    )
  }
  return (
    <section className="section">
      {title && <h3>{title}</h3>}
      <div className="section-body">{children}</div>
    </section>
  )
}

/** Een korte mededeling in het paneel. */
export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' | 'success' }) {
  return <p className={`note note-${tone}`}>{children}</p>
}

/** De knop onderaan elk paneel die naar de volgende stap gaat. */
export function NextStepButton({ to, label }: { to: StepId; label: string }) {
  return (
    <div className="next-step">
      <button type="button" className="btn btn-primary btn-wide" onClick={() => useStore.getState().setUi({ step: to, fitRequest: useStore.getState().ui.fitRequest + 1 })}>
        {label} →
      </button>
    </div>
  )
}

/** Toont een melding als er nog geen foto is geladen. */
export function NeedsIris({ children }: { children: ReactNode }) {
  const hasIris = useStore((s) => s.project.irises.length > 0)
  if (hasIris) return <>{children}</>
  return (
    <>
      <Note>Er is nog geen foto geladen. Ga eerst naar stap 1 en open een foto.</Note>
      <NextStepButton to="import" label="Naar stap 1: Foto's openen" />
    </>
  )
}
