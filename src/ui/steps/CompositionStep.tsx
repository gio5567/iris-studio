// Stap 5 "Compositie": formaat van de afdruk, indeling, irissen en tekst.
import { applyTemplate, getTemplate, MERGE_SOFTNESS, TEMPLATES, templateSlots, type TemplateInfo } from '../../compose/templates'
import { createTextLayer, TEXT_FONTS } from '../../compose/text'
import { defaultPlacement, newId, useStore } from '../../core/store'
import type { BlendMode, Id, Placement, TemplateId, TextLayer } from '../../core/types'
import { Button, ButtonRow, Choice, ColorField, Field, NeedsIris, NextStepButton, Note, Section, Select, Slider, TextField, type Option } from '../controls'
import { PrintSizeField } from '../PrintSizeField'
import './compose-steps.css'

const pct = (v: number) => `${Math.round(v * 100)} %`
const cm = (v: number) => `${v.toFixed(1).replace('.', ',')} cm`

const BLEND_OPTIONS: Option<BlendMode>[] = [
  { value: 'normal', label: 'Normaal (aanbevolen)' },
  { value: 'screen', label: 'Oplichten (zacht)' },
  { value: 'lighten', label: 'Alleen waar het lichter is' },
  { value: 'add', label: 'Optellen (fel)' },
  { value: 'overlay', label: 'Contrast versterken' },
  { value: 'multiply', label: 'Donkerder maken' },
]

function updatePlacement(irisId: Id, recipe: (pl: Placement) => void, markFree = false) {
  useStore.getState().update((p) => {
    const pl = p.composition.placements.find((x) => x.irisId === irisId)
    if (!pl) return
    recipe(pl)
    if (markFree) p.composition.template = 'free'
  })
}

function updateText(id: Id, recipe: (t: TextLayer) => void) {
  useStore.getState().update((p) => {
    const t = p.composition.texts.find((x) => x.id === id)
    if (t) recipe(t)
  })
}

// ---------------------------------------------------------------------------
// Indeling

/** Klein schematisch plaatje van een sjabloon, in de verhouding van het doek. */
function TemplatePicture({ template, count, w, h }: { template: TemplateId; count: number; w: number; h: number }) {
  const slots =
    template === 'free'
      ? [
          { x: w * 0.3, y: h * 0.36, size: 0.42 },
          { x: w * 0.72, y: h * 0.3, size: 0.2 },
          { x: w * 0.64, y: h * 0.72, size: 0.3 },
        ]
      : templateSlots(template, count, w, h)
  const pad = 0.04
  return (
    <svg className="template-pic" viewBox={`${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`} aria-hidden="true">
      <rect className="tp-canvas" x={0} y={0} width={w} height={h} rx={0.03} vectorEffect="non-scaling-stroke" />
      {slots.map((s, i) => (
        <g key={i}>
          <circle className="tp-iris" cx={s.x} cy={s.y} r={s.size / 2} vectorEffect="non-scaling-stroke" />
          <circle className="tp-pupil" cx={s.x} cy={s.y} r={s.size * 0.16} />
        </g>
      ))}
    </svg>
  )
}

function TemplateSection() {
  const comp = useStore((s) => s.project.composition)
  const irises = useStore((s) => s.project.irises)
  const short = Math.min(comp.widthCm, comp.heightCm)
  const w = comp.widthCm / short
  const h = comp.heightCm / short

  const apply = (info: TemplateInfo) => {
    const { project, ui, update, setUi } = useStore.getState()
    const placed = project.composition.placements.map((p) => p.irisId)
    const rest = project.irises.map((i) => i.id).filter((id) => !placed.includes(id))
    let ids = [...placed, ...rest]
    // Bij een enkele iris: neem de iris die nu gekozen is.
    const preferred = ui.selection?.type === 'placement' ? ui.selection.id : ui.activeIrisId
    if (info.id === 'single' && preferred && ids.includes(preferred)) ids = [preferred, ...ids.filter((id) => id !== preferred)]
    const next = applyTemplate(project.composition, info.id, ids)
    update((p) => void (p.composition = next))
    const sel = ui.selection
    if (sel?.type === 'placement' && !next.placements.some((p) => p.irisId === sel.id)) setUi({ selection: null })
  }

  const tooFew = TEMPLATES.some((t) => irises.length < t.irisCount[0])
  const current = getTemplate(comp.template)

  return (
    <Section title="Indeling">
      <Field label="Kies een indeling" help="Klik op een plaatje en het programma zet de irissen netjes neer, passend bij het gekozen formaat. Daarna kunt u ze in het werkvenster nog met de hand verschuiven.">
        <div className="gallery">
          {TEMPLATES.map((t) => {
            const count = t.id === 'grid' ? Math.min(6, Math.max(3, irises.length)) : t.irisCount[0]
            return (
              <button key={t.id} type="button" className={`gallery-card${comp.template === t.id ? ' is-active' : ''}`} title={t.description} disabled={irises.length < t.irisCount[0]} onClick={() => apply(t)}>
                <TemplatePicture template={t.id} count={count} w={w} h={h} />
                <span>{t.label}</span>
              </button>
            )
          })}
        </div>
      </Field>
      <Note>
        Gekozen: <strong>{current.label}</strong>. {current.description}
      </Note>
      {tooFew && (
        <Note>
          De grijze indelingen hebben meer foto's nodig. U heeft nu {irises.length === 1 ? 'een foto' : `${irises.length} foto's`}; open meer foto's in stap 1 om ze te gebruiken.
        </Note>
      )}
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Irissen op het doek

function IrisSection() {
  const comp = useStore((s) => s.project.composition)
  const irises = useStore((s) => s.project.irises)
  const selection = useStore((s) => s.ui.selection)
  const setUi = useStore((s) => s.setUi)
  const short = Math.min(comp.widthCm, comp.heightCm)

  const placements = comp.placements
  const nameOf = (id: Id) => irises.find((i) => i.id === id)?.name ?? 'Iris'
  const selectedId = selection?.type === 'placement' && placements.some((p) => p.irisId === selection.id) ? selection.id : placements.length === 1 ? placements[0].irisId : null
  const pl = placements.find((p) => p.irisId === selectedId)
  const index = pl ? placements.indexOf(pl) : -1
  const unplaced = irises.filter((i) => !placements.some((p) => p.irisId === i.id))

  const reorder = (delta: number) =>
    useStore.getState().update((p) => {
      const list = p.composition.placements
      const i = list.findIndex((x) => x.irisId === selectedId)
      const j = i + delta
      if (i < 0 || j < 0 || j >= list.length) return
      const tmp = list[i]
      list[i] = list[j]
      list[j] = tmp
    })

  const add = (irisId: Id) => {
    useStore.getState().update((p) => {
      const n = p.composition.placements.length
      // Zet een nieuwe iris iets verschoven neer, zodat hij niet precies op een andere ligt.
      const shift = n === 0 ? 0 : Math.min(0.3, 0.08 * n)
      p.composition.placements.push({ ...defaultPlacement(irisId), size: n === 0 ? 0.52 : 0.4, x: 0.5 + shift, y: 0.5 + shift })
      p.composition.template = 'free'
    })
    setUi({ selection: { type: 'placement', id: irisId } })
  }

  return (
    <Section title="Irissen op het doek">
      {placements.length === 0 && <Note tone="warning">Er staat nog geen iris op het doek. Kies hierboven een indeling of voeg hieronder een iris toe.</Note>}
      {placements.length > 1 && (
        <Select
          label="Welke iris wilt u aanpassen"
          help="Kies hier een iris, of klik in het werkvenster op de iris zelf. De gekozen iris krijgt een oranje rand met bolletjes."
          value={selectedId ?? ''}
          options={[...(selectedId ? [] : [{ value: '', label: 'Kies een iris...' }]), ...placements.map((p) => ({ value: p.irisId, label: nameOf(p.irisId) }))]}
          onChange={(v) => setUi({ selection: v ? { type: 'placement', id: v } : null })}
        />
      )}
      {pl && (
        <>
          <Slider
            label={`Grootte van ${nameOf(pl.irisId)}`}
            help="De doorsnede van de iris op de afdruk. U kunt ook in het werkvenster aan een hoekbolletje slepen."
            value={pl.size}
            min={0.05}
            max={1.5}
            step={0.005}
            format={(v) => cm(v * short)}
            onChange={(v) => updatePlacement(pl.irisId, (x) => void (x.size = v), true)}
          />
          <Slider
            label="Draaien"
            help="Draait de iris om zijn middelpunt. U kunt ook in het werkvenster aan het ronde bolletje boven de iris slepen."
            value={Math.round((pl.rotation * 180) / Math.PI)}
            min={-180}
            max={180}
            step={1}
            defaultValue={0}
            format={(v) => `${v}°`}
            onChange={(v) =>
              updatePlacement(pl.irisId, (x) => {
                const next = (v * Math.PI) / 180
                // De overgang tussen twee samengevoegde irissen blijft op zijn plek.
                if (x.clip) x.clip.angle -= next - x.rotation
                x.rotation = next
              })
            }
          />
          <Slider label="Dekking" help="Hoe doorzichtig de iris is. Bij 100 % is hij volledig zichtbaar." value={pl.opacity} min={0} max={1} step={0.01} defaultValue={1} format={pct} onChange={(v) => updatePlacement(pl.irisId, (x) => void (x.opacity = v))} />
          <Field label="In het midden zetten" help="Zet de iris precies in het midden van het doek: tussen links en rechts, of tussen boven en onder.">
            <ButtonRow>
              <Button onClick={() => updatePlacement(pl.irisId, (x) => void (x.x = 0.5), true)} disabled={Math.abs(pl.x - 0.5) < 1e-6}>
                Links-rechts
              </Button>
              <Button onClick={() => updatePlacement(pl.irisId, (x) => void (x.y = 0.5), true)} disabled={Math.abs(pl.y - 0.5) < 1e-6}>
                Boven-onder
              </Button>
            </ButtonRow>
          </Field>
          {placements.length > 1 && (
            <Field label="Volgorde" help="Bepaalt welke iris bovenop ligt als twee irissen elkaar overlappen.">
              <ButtonRow>
                <Button onClick={() => reorder(1)} disabled={index >= placements.length - 1}>
                  Naar voren
                </Button>
                <Button onClick={() => reorder(-1)} disabled={index <= 0}>
                  Naar achteren
                </Button>
              </ButtonRow>
            </Field>
          )}
          <Section advanced>
            {pl.clip && (
              <Slider
                label="Zachtheid van de overgang"
                help="Hoe geleidelijk deze iris overloopt in de iris ernaast. Naar rechts wordt de overgang breder en zachter. Stel dit bij beide irissen gelijk in."
                value={pl.clip.softness}
                min={0.02}
                max={1}
                step={0.01}
                defaultValue={MERGE_SOFTNESS}
                onChange={(v) =>
                  updatePlacement(pl.irisId, (x) => {
                    if (x.clip) x.clip.softness = v
                  })
                }
              />
            )}
            {pl.clip && (
              <Button
                wide
                help="Maakt de iris weer helemaal rond en zichtbaar, zonder zachte overgang naar de iris ernaast."
                onClick={() =>
                  updatePlacement(
                    pl.irisId,
                    (x) => {
                      delete x.clip
                    },
                    true,
                  )
                }
              >
                Overgang weghalen
              </Button>
            )}
            <Select label="Manier van mengen" help="Hoe de iris met alles erachter wordt gemengd. Normaal is bijna altijd goed; Oplichten laat twee overlappende irissen door elkaar heen schijnen." value={pl.blend} options={BLEND_OPTIONS} onChange={(v) => updatePlacement(pl.irisId, (x) => void (x.blend = v))} />
          </Section>
          <Button
            wide
            variant="danger"
            help="Haalt deze iris van het doek. De foto en uw bewerkingen blijven bewaard; u kunt de iris hieronder weer toevoegen."
            onClick={() => {
              useStore.getState().update((p) => {
                p.composition.placements = p.composition.placements.filter((x) => x.irisId !== pl.irisId)
                p.composition.template = 'free'
              })
              setUi({ selection: null })
            }}
          >
            {nameOf(pl.irisId)} van het doek halen
          </Button>
        </>
      )}
      {unplaced.length > 0 && (
        <Field label="Nog niet op het doek" help="Deze irissen staan nog niet op het doek. Klik op een naam om die iris toe te voegen; daarna kunt u hem verslepen.">
          <ButtonRow>
            {unplaced.map((i) => (
              <Button key={i.id} onClick={() => add(i.id)}>
                {i.name} toevoegen
              </Button>
            ))}
          </ButtonRow>
        </Field>
      )}
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Tekst

function TextCard({ t, short }: { t: TextLayer; short: number }) {
  const selected = useStore((s) => s.ui.selection?.type === 'text' && s.ui.selection.id === t.id)
  const set = (recipe: (x: TextLayer) => void) => updateText(t.id, recipe)
  const fontOptions = TEXT_FONTS.some((f) => f.value === t.font) ? TEXT_FONTS : [...TEXT_FONTS, { value: t.font, label: t.font }]
  const title = t.text.trim() ? `Tekst: ${t.text.length > 22 ? `${t.text.slice(0, 22)}...` : t.text}` : 'Tekst (leeg)'
  return (
    <div className="item-card">
      <Section collapsible defaultOpen title={`${title}${selected ? ' (gekozen)' : ''}`}>
        <TextField label="Tekst" help="Typ hier de tekst, bijvoorbeeld een naam of een datum." value={t.text} placeholder="Bijvoorbeeld: Anna, 2026" onChange={(v) => set((x) => void (x.text = v))} />
        <Select label="Lettertype" help="De vorm van de letters. Een letter met schreef (Georgia) oogt klassiek, een letter zonder schreef (Segoe UI) modern." value={t.font} options={fontOptions} onChange={(v) => set((x) => void (x.font = v))} />
        <Slider label="Lettergrootte" help="De hoogte van de letters op de afdruk, in centimeters." value={t.size} min={0.01} max={0.3} step={0.001} defaultValue={0.045} format={(v) => cm(v * short)} onChange={(v) => set((x) => void (x.size = v))} />
        <ColorField label="Kleur van de tekst" help="Klik op het vlak om de kleur van de letters te kiezen. Wit of lichtgrijs is op een zwarte achtergrond het best leesbaar." value={t.color} onChange={(v) => set((x) => void (x.color = v))} />
        <Choice
          label="Uitlijning"
          help="Bepaalt of de tekst vanaf zijn plek naar rechts loopt (Links), eromheen staat (Midden) of ervoor eindigt (Rechts)."
          value={t.align}
          options={[
            { value: 'left', label: 'Links' },
            { value: 'center', label: 'Midden' },
            { value: 'right', label: 'Rechts' },
          ]}
          onChange={(v) => set((x) => void (x.align = v))}
        />
        <Slider label="Dekking" help="Hoe doorzichtig de tekst is. Een iets doorzichtige tekst valt minder op naast de iris." value={t.opacity} min={0} max={1} step={0.01} defaultValue={1} format={pct} onChange={(v) => set((x) => void (x.opacity = v))} />
        <Slider label="Ruimte tussen de letters" help="Naar rechts komen de letters verder uit elkaar. Een beetje extra ruimte staat chic bij een naam in hoofdletters." value={t.letterSpacing} min={-0.05} max={0.6} step={0.01} defaultValue={0.05} onChange={(v) => set((x) => void (x.letterSpacing = v))} />
        <ButtonRow>
          <Button
            help="Zet de tekst precies midden tussen de linker- en rechterrand van het doek."
            onClick={() =>
              set((x) => {
                x.x = 0.5
                x.align = 'center'
              })
            }
          >
            In het midden zetten
          </Button>
          <Button
            variant="danger"
            help="Haalt deze tekst weg. Met Ongedaan maken krijgt u hem terug."
            onClick={() => {
              useStore.getState().update((p) => void (p.composition.texts = p.composition.texts.filter((x) => x.id !== t.id)))
              if (selected) useStore.getState().setUi({ selection: null })
            }}
          >
            Tekst verwijderen
          </Button>
        </ButtonRow>
      </Section>
    </div>
  )
}

function TextSection() {
  const comp = useStore((s) => s.project.composition)
  const short = Math.min(comp.widthCm, comp.heightCm)
  const add = () => {
    const layer = createTextLayer(newId('text'))
    // Een volgende tekst komt iets hoger, zodat ze niet op elkaar liggen.
    layer.y = Math.max(0.1, 0.92 - 0.07 * useStore.getState().project.composition.texts.length)
    useStore.getState().update((p) => void p.composition.texts.push(layer))
    useStore.getState().setUi({ selection: { type: 'text', id: layer.id } })
  }
  return (
    <Section title="Tekst">
      {comp.texts.map((t) => (
        <TextCard key={t.id} t={t} short={short} />
      ))}
      <Button wide help="Zet een regel tekst op het doek, bijvoorbeeld een naam of een datum. In het werkvenster sleept u de tekst naar de goede plek." onClick={add}>
        Tekst toevoegen
      </Button>
    </Section>
  )
}

export function CompositionPanel() {
  return (
    <NeedsIris>
      <Section title="Formaat van de afdruk">
        <PrintSizeField />
      </Section>
      <TemplateSection />
      <IrisSection />
      <TextSection />
      <NextStepButton to="export" label="Verder naar stap 6: Opslaan" />
    </NeedsIris>
  )
}
