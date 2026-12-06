// Het hulpvenster: uitleg van het scherm, van elke stap, en van elke optie in
// de stap waarin de gebruiker bezig is. De stapuitleg komt uit de
// stapdefinities en de optie-uitleg wordt uit het paneel zelf gelezen, zodat
// het hulpvenster altijd klopt met de app.
// Eigendom van de hoofdsessie.

import { useEffect, useState } from 'react'
import { useStore } from '../core/store'
import { STEPS, getStep } from './steps'

interface OptionHelp {
  label: string
  help: string
}

interface OptionGroup {
  title: string
  options: OptionHelp[]
}

/** Lees alle opties met hun uitleg uit het paneel van de actieve stap. */
function readPanelOptions(): OptionGroup[] {
  const groups: OptionGroup[] = []
  const body = document.querySelector('.panel-body')
  if (!body) return groups
  const seen = new Set<string>()
  for (const field of body.querySelectorAll('.field')) {
    const help = field.querySelector(':scope > .help')?.textContent?.trim()
    if (!help) continue
    const label =
      field.querySelector(':scope > .field-head .field-label')?.textContent?.trim() ??
      field.querySelector(':scope > button')?.textContent?.trim() ??
      ''
    if (!label || seen.has(label + help)) continue
    seen.add(label + help)
    // Het kopje van de groep waar de optie in staat.
    const section = field.closest('.section')
    const title = section?.querySelector(':scope > h3, :scope > summary')?.textContent?.trim() || 'Algemeen'
    let group = groups.find((g) => g.title === title)
    if (!group) {
      group = { title, options: [] }
      groups.push(group)
    }
    group.options.push({ label: label.replace(/\s*→$/, ''), help })
  }
  return groups
}

export function HelpDialog({ onClose, onStartTour }: { onClose: () => void; onStartTour: () => void }) {
  const stepId = useStore((s) => s.ui.step)
  const current = getStep(stepId)
  const [options, setOptions] = useState<OptionGroup[]>([])

  useEffect(() => {
    setOptions(readPanelOptions())
  }, [stepId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const goTo = (id: (typeof STEPS)[number]['id']) => {
    const s = useStore.getState()
    s.setUi({ step: id, fitRequest: s.ui.fitRequest + 1 })
    onClose()
  }

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Hulp">
        <header className="dialog-head">
          <h2>Hulp bij Iris Studio</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Sluiten
          </button>
        </header>
        <div className="dialog-body">
          <section>
            <button type="button" className="btn btn-primary" onClick={onStartTour}>
              Rondleiding door het scherm bekijken
            </button>
          </section>

          <section className="dialog-current">
            <h3>
              <span className="step-num">{current.number}</span> U bent nu bij: {current.label}
            </h3>
            <p>{current.intro}</p>
            <ol>
              {current.howTo.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
            {options.length > 0 && (
              <div className="help-options">
                <h3>Alle opties van deze stap</h3>
                {options.map((g) => (
                  <div key={g.title}>
                    <h4>{g.title}</h4>
                    <dl>
                      {g.options.map((o, i) => (
                        <div key={i}>
                          <dt>{o.label}</dt>
                          <dd>{o.help}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <h3>Het scherm</h3>
            <ul>
              <li>
                <strong>Bovenaan</strong> staan de zes stappen. U werkt van links naar rechts, maar u kunt altijd terug naar een eerdere stap.
              </li>
              <li>
                <strong>Links</strong> staan de foto's die u heeft geopend. Klik op een foto om daarmee te werken.
              </li>
              <li>
                <strong>In het midden</strong> ziet u de foto of de afdruk. Draai aan het muiswiel om in en uit te zoomen. Sleep met de muis om het beeld te verschuiven.
              </li>
              <li>
                <strong>Rechts</strong> staan de opties van de stap waarin u bezig bent. Onder "Meer opties" vindt u de instellingen die u minder vaak nodig heeft.
              </li>
              <li>
                Iets fout gedaan? Klik bovenaan op <strong>Ongedaan maken</strong>. U kunt zo veel stappen terug als u wilt.
              </li>
              <li>
                Zet <strong>Uitleg bij opties</strong> aan om onder elke optie te lezen wat die doet. Staat het uit, klik dan op het vraagteken naast een optie.
              </li>
            </ul>
          </section>

          {STEPS.map((s) => (
            <section key={s.id}>
              <h3>
                <span className="step-num">{s.number}</span> {s.label}
              </h3>
              <p>{s.intro}</p>
              <ol>
                {s.howTo.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ol>
              <button type="button" className="btn btn-quiet" onClick={() => goTo(s.id)}>
                Naar deze stap →
              </button>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
