// Stap 3 "Verbeteren": reflecties weghalen en licht, kleur en detail bijstellen.

import { useEffect } from 'react'
import { assets } from '../../core/assets'
import { defaultAdjustments, updateActiveIris, useActiveIris, useStore } from '../../core/store'
import { ADJUSTMENT_DEFS } from '../../core/types'
import type { AdjustmentDef } from '../../core/types'
import { HealPanel } from '../../heal/HealPanel'
import { autoAdjustments, irisSampleSource } from '../../render/develop'
import { Button, NeedsIris, NextStepButton, Note, Section, Slider } from '../controls'
import './EnhanceStep.css'

const GROUPS: { id: AdjustmentDef['group']; title: string; more: string }[] = [
  { id: 'licht', title: 'Licht', more: 'Meer opties voor licht' },
  { id: 'kleur', title: 'Kleur', more: 'Meer opties voor kleur' },
  { id: 'detail', title: 'Detail', more: 'Meer opties voor detail' },
  { id: 'pupil', title: 'Pupil', more: 'Meer opties voor de pupil' },
]

function formatValue(def: AdjustmentDef, v: number): string {
  if (def.key === 'exposure') return `${v > 0 ? '+' : ''}${v.toFixed(2)}`
  if (def.key === 'sharpenRadius') return v.toFixed(1)
  if (def.min < 0) return `${v > 0 ? '+' : ''}${Math.round(v)}`
  return `${Math.round(v)}`
}

function AdjustmentSlider({ def, value }: { def: AdjustmentDef; value: number }) {
  return (
    <Slider
      label={def.label}
      help={def.help}
      value={value}
      min={def.min}
      max={def.max}
      step={def.step}
      defaultValue={def.default}
      format={(v) => formatValue(def, v)}
      onChange={(v) =>
        updateActiveIris((iris) => {
          iris.adjustments[def.key] = v
        })
      }
    />
  )
}

/** Knop die de foto zonder bewerkingen toont zolang hij ingedrukt is. */
function CompareButton() {
  const compare = useStore((s) => s.ui.compare)
  const set = (on: boolean) => {
    if (useStore.getState().ui.compare !== on) useStore.getState().setUi({ compare: on })
  }
  // Nooit in "voor" blijven hangen als het paneel verdwijnt of de muis buiten het venster wordt losgelaten.
  useEffect(() => {
    const off = () => set(false)
    window.addEventListener('pointerup', off)
    window.addEventListener('pointercancel', off)
    window.addEventListener('blur', off)
    return () => {
      window.removeEventListener('pointerup', off)
      window.removeEventListener('pointercancel', off)
      window.removeEventListener('blur', off)
      off()
    }
  }, [])
  const isKey = (e: React.KeyboardEvent) => e.key === ' ' || e.key === 'Enter'
  return (
    <div
      className="enhance-compare"
      onPointerDown={(e) => e.button === 0 && set(true)}
      onKeyDown={(e) => isKey(e) && set(true)}
      onKeyUp={(e) => isKey(e) && set(false)}
      onBlur={() => set(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <Button
        wide
        active={compare}
        onClick={() => {}}
        help="Houd deze knop ingedrukt om de foto te zien zoals hij was, zonder uw aanpassingen. Laat los om het resultaat weer te zien."
      >
        {compare ? 'U ziet nu: voor' : 'Voor / na (ingedrukt houden)'}
      </Button>
    </div>
  )
}

export function EnhancePanel() {
  const iris = useActiveIris()
  const iso = useStore((s) => s.project.photos.find((p) => p.id === iris?.photoId)?.iso)
  const a = iris?.adjustments
  const defaults = defaultAdjustments()
  // Een project van voor een nieuwe regelaar heeft die waarde nog niet: dan geldt de standaard.
  const valueOf = (d: AdjustmentDef) => (a && Number.isFinite(a[d.key]) ? a[d.key] : d.default)
  const changed = !!a && ADJUSTMENT_DEFS.some((d) => Math.abs(valueOf(d) - defaults[d.key]) > d.step / 2)

  const auto = () => {
    const current = useStore.getState().project.irises.find((i) => i.id === useStore.getState().ui.activeIrisId)
    if (!current) return
    // Meet de iris zelf (licht, kleur, korrel) en kiest daar de regelaars bij.
    const next = autoAdjustments(assets.getRaster(current.photoId), current.geometry, iso, irisSampleSource(current))
    updateActiveIris((i) => {
      i.adjustments = next
      i.autoEnhanced = true
    })
  }

  // De eerste keer dat een iris in deze stap komt, verbetert het programma hem
  // vanzelf: zonder bewerking oogt een irisfoto flets en minder scherp.
  const irisId = iris?.id
  // Niet als er al iets is ingesteld (een project van voor deze functie).
  const needsAuto = !!iris && !iris.autoEnhanced && !changed
  useEffect(() => {
    if (needsAuto) auto()
  }, [irisId, needsAuto]) // eslint-disable-line

  const reset = () =>
    updateActiveIris((i) => {
      i.adjustments = defaultAdjustments()
      i.autoEnhanced = true
    })

  return (
    <NeedsIris>
      <HealPanel />

      {a && (
        <>
          <Section title="Snel beginnen">
            <Note>Het programma heeft deze iris al automatisch verbeterd. Met de regelaars hieronder stelt u het resultaat bij.</Note>
            <Button
              wide
              variant="primary"
              onClick={auto}
              help={
                'Laat het programma opnieuw zelf een goed beginpunt kiezen: overal even licht, de juiste helderheid, ' +
                'sprekende vezels en kleur, en zo scherp als de foto toelaat. ' +
                'Daarna kunt u met de regelaars hieronder verder bijstellen.'
              }
            >
              Opnieuw automatisch verbeteren
            </Button>
            {iso !== undefined && iso >= 800 && (
              <Note>Deze foto is gemaakt met ISO {iso}. Daarbij hoort meer korrel; "Automatisch verbeteren" haalt daarom extra ruis weg.</Note>
            )}
            <CompareButton />
          </Section>

          {GROUPS.map((g) => {
            const defs = ADJUSTMENT_DEFS.filter((d) => d.group === g.id)
            const basic = defs.filter((d) => !d.advanced)
            const advanced = defs.filter((d) => d.advanced)
            if (!defs.length) return null
            return (
              <Section key={g.id} title={g.title}>
                {basic.map((d) => (
                  <AdjustmentSlider key={d.key} def={d} value={valueOf(d)} />
                ))}
                {advanced.length > 0 && (
                  <Section advanced title={g.more}>
                    {advanced.map((d) => (
                      <AdjustmentSlider key={d.key} def={d} value={valueOf(d)} />
                    ))}
                  </Section>
                )}
              </Section>
            )
          })}

          <Section>
            <Button
              wide
              variant="quiet"
              disabled={!changed}
              onClick={reset}
              help="Zet alle regelaars van deze iris terug naar het begin. Weggehaalde reflecties blijven weg. Met Ongedaan maken krijgt u uw instellingen terug."
            >
              Alles terugzetten
            </Button>
          </Section>
        </>
      )}

      <NextStepButton to="environment" label="Verder naar stap 4: Omgeving" />
    </NeedsIris>
  )
}
