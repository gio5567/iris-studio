// Stap 4 "Omgeving": de achtergrond en de effecten rond de iris.
import { useEffect, useRef, useState } from 'react'
import { assets, useAssetsVersion } from '../../core/assets'
import { newId, showError, useStore, withBusy } from '../../core/store'
import type { Background, BlendMode, EffectKind, EffectLayer, GradientStop } from '../../core/types'
import { ACCEPTED_EXTENSIONS, decodeFile } from '../../io'
import { createEffectLayer, EFFECT_LIST, getEffect } from '../../render/effects'
import { effectThumbnails } from '../../render/effects/thumbnails'
import { Button, ButtonRow, Choice, ColorField, Field, NeedsIris, NextStepButton, Note, Section, Select, Slider, Toggle, type Option } from '../controls'
import './compose-steps.css'

type BgMode = 'black' | 'color' | 'gradient' | 'image'

const BLEND_OPTIONS: Option<BlendMode>[] = [
  { value: 'screen', label: 'Oplichten (zacht, aanbevolen)' },
  { value: 'add', label: 'Optellen (fel)' },
  { value: 'lighten', label: 'Alleen waar het lichter is' },
  { value: 'normal', label: 'Normaal (dekkend)' },
  { value: 'overlay', label: 'Contrast versterken' },
  { value: 'multiply', label: 'Donkerder maken' },
]

const pct = (v: number) => `${Math.round(v * 100)} %`

function updateBackground(recipe: (bg: Background) => void) {
  useStore.getState().update((p) => recipe(p.composition.background))
}

function updateEffect(id: string, recipe: (fx: EffectLayer) => void) {
  useStore.getState().update((p) => {
    const fx = p.composition.effects.find((e) => e.id === id)
    if (fx) recipe(fx)
  })
}

function bgMode(bg: Background): BgMode {
  if (bg.kind === 'gradient') return 'gradient'
  if (bg.kind === 'image') return 'image'
  return bg.color.toLowerCase() === '#000000' ? 'black' : 'color'
}

function gradientCss(stops: GradientStop[]): string {
  const sorted = [...stops].sort((a, b) => a.pos - b.pos)
  return `linear-gradient(90deg, ${sorted.map((s) => `${s.color} ${Math.round(s.pos * 100)}%`).join(', ')})`
}

// ---------------------------------------------------------------------------

function BackgroundSection() {
  const bg = useStore((s) => s.project.composition.background)
  useAssetsVersion()
  const fileRef = useRef<HTMLInputElement>(null)
  const mode = bgMode(bg)
  const hasImage = !!bg.imageId && assets.has(bg.imageId)

  const setMode = (m: BgMode) =>
    updateBackground((b) => {
      if (m === 'black') {
        b.kind = 'color'
        b.color = '#000000'
      } else if (m === 'color') {
        b.kind = 'color'
        if (b.color.toLowerCase() === '#000000') b.color = '#14213d'
      } else {
        b.kind = m
      }
    })

  const pickImage = async (file: File | undefined) => {
    if (!file) return
    try {
      const decoded = await withBusy('De afbeelding wordt geopend...', () => decodeFile(file))
      const id = newId('bg')
      assets.putRaster(id, decoded.raster)
      updateBackground((b) => {
        b.kind = 'image'
        b.imageId = id
      })
    } catch (e) {
      console.error(e)
      showError(`De afbeelding "${file.name}" kon niet worden geopend. Kies een JPEG-, PNG- of TIFF-bestand.`)
    }
  }

  const stops = bg.gradient.stops

  return (
    <Section title="Achtergrond">
      <Choice<BgMode>
        label="Soort achtergrond"
        help="Zwart laat de iris het sterkst uitkomen en is de gebruikelijke keuze. U kunt ook een kleur, een verloop tussen kleuren of een eigen afbeelding kiezen."
        value={mode}
        options={[
          { value: 'black', label: 'Zwart' },
          { value: 'color', label: 'Kleur' },
          { value: 'gradient', label: 'Verloop' },
          { value: 'image', label: 'Afbeelding' },
        ]}
        onChange={setMode}
      />

      {mode === 'color' && (
        <ColorField label="Kleur van de achtergrond" help="Klik op het vlak om een kleur te kiezen. Donkere kleuren laten de iris het mooist uitkomen." value={bg.color} onChange={(v) => updateBackground((b) => void (b.color = v))} />
      )}

      {mode === 'gradient' && (
        <>
          <Choice
            label="Vorm van het verloop"
            help="Rond: de eerste kleur zit in het midden en loopt naar buiten over in de laatste. Recht: de kleuren lopen van de ene kant van het doek naar de andere."
            value={bg.gradient.type}
            options={[
              { value: 'radial', label: 'Rond' },
              { value: 'linear', label: 'Recht' },
            ]}
            onChange={(v) => updateBackground((b) => void (b.gradient.type = v))}
          />
          {bg.gradient.type === 'linear' && (
            <Slider label="Richting" help="De hoek waaronder de kleuren over het doek lopen. 0 is van links naar rechts, 90 is van boven naar beneden." value={bg.gradient.angle} min={0} max={360} step={1} defaultValue={90} format={(v) => `${Math.round(v)}°`} onChange={(v) => updateBackground((b) => void (b.gradient.angle = v))} />
          )}
          <Field label="Kleuren van het verloop" help="Zo loopt het verloop van begin (links) naar eind (rechts). Hieronder stelt u elke kleur en zijn plaats in.">
            <div className="gradient-bar" style={{ background: gradientCss(stops) }} />
          </Field>
          {stops.map((stop, i) => (
            <div className="stop-card" key={i}>
              <ColorField label={`Kleur ${i + 1}`} help="Klik op het vlak om deze kleur van het verloop te kiezen." value={stop.color} onChange={(v) => updateBackground((b) => void (b.gradient.stops[i].color = v))} />
              <Slider
                label={`Plaats van kleur ${i + 1}`}
                help={bg.gradient.type === 'radial' ? 'Waar deze kleur zit: 0 % is het midden van het doek, 100 % de buitenrand.' : 'Waar deze kleur zit: 0 % is het begin van het verloop, 100 % het eind.'}
                value={stop.pos}
                min={0}
                max={1}
                step={0.01}
                format={pct}
                onChange={(v) => updateBackground((b) => void (b.gradient.stops[i].pos = v))}
              />
              {stops.length > 2 && (
                <Button variant="quiet" help="Haalt deze kleur uit het verloop." onClick={() => updateBackground((b) => void b.gradient.stops.splice(i, 1))}>
                  Kleur {i + 1} weghalen
                </Button>
              )}
            </div>
          ))}
          <Button
            wide
            help="Voegt een extra kleur toe, halverwege het verloop. Zo maakt u een verloop met drie of meer kleuren."
            disabled={stops.length >= 6}
            onClick={() =>
              updateBackground((b) => {
                const sorted = [...b.gradient.stops].sort((x, y) => x.pos - y.pos)
                const a = sorted[Math.max(0, sorted.length - 2)]
                const z = sorted[sorted.length - 1]
                b.gradient.stops.push({ pos: Math.round(((a.pos + z.pos) / 2) * 100) / 100, color: a.color })
                b.gradient.stops.sort((x, y) => x.pos - y.pos)
              })
            }
          >
            Kleur toevoegen
          </Button>
        </>
      )}

      {mode === 'image' && (
        <>
          <input
            ref={fileRef}
            className="file-input-hidden"
            type="file"
            accept={[...ACCEPTED_EXTENSIONS, 'image/jpeg', 'image/png', 'image/tiff'].join(',')}
            onChange={(e) => {
              void pickImage(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <Button wide variant={hasImage ? 'secondary' : 'primary'} help="Kies een foto van uw computer als achtergrond, bijvoorbeeld een sterrenhemel of een structuur." onClick={() => fileRef.current?.click()}>
            {hasImage ? 'Andere afbeelding kiezen' : 'Afbeelding kiezen'}
          </Button>
          {!hasImage && <Note>Er is nog geen afbeelding gekozen. Tot die tijd blijft de achtergrond zwart.</Note>}
          {hasImage && (
            <>
              <Choice
                label="Passend maken"
                help="Vullend: de afbeelding bedekt het hele doek en er valt aan de randen iets af. Passend: de hele afbeelding is zichtbaar, met zo nodig zwarte randen."
                value={bg.imageFit}
                options={[
                  { value: 'cover', label: 'Vullend' },
                  { value: 'contain', label: 'Passend' },
                ]}
                onChange={(v) => updateBackground((b) => void (b.imageFit = v))}
              />
              <Slider label="Donkerder maken" help="Maakt de achtergrond donkerder, zodat de iris meer opvalt." value={bg.imageDim} min={0} max={1} step={0.01} defaultValue={0.3} format={pct} onChange={(v) => updateBackground((b) => void (b.imageDim = v))} />
              <Slider label="Vervagen" help="Maakt de achtergrond onscherp, zodat hij de aandacht niet van de iris afleidt." value={bg.imageBlur} min={0} max={1} step={0.01} defaultValue={0} format={pct} onChange={(v) => updateBackground((b) => void (b.imageBlur = v))} />
            </>
          )}
        </>
      )}
    </Section>
  )
}

// ---------------------------------------------------------------------------

function EffectGallery() {
  const effects = useStore((s) => s.project.composition.effects)
  const [thumbs, setThumbs] = useState<Partial<Record<EffectKind, string>>>({})
  useEffect(() => {
    const t = setTimeout(() => setThumbs(effectThumbnails()), 30)
    return () => clearTimeout(t)
  }, [])

  const add = (kind: EffectKind) => {
    const layer = createEffectLayer(kind, newId('fx'))
    useStore.getState().update((p) => void p.composition.effects.push(layer))
    useStore.getState().setUi({ selection: { type: 'effect', id: layer.id } })
  }

  return (
    <Field label="Effect toevoegen" help="Klik op een effect om het rond de iris te zetten. U kunt meerdere effecten combineren, en hetzelfde effect ook vaker toevoegen. Onder de plaatjes stelt u elk toegevoegd effect in.">
      <div className="gallery">
        {EFFECT_LIST.map((def) => {
          const count = effects.filter((e) => e.kind === def.kind).length
          return (
            <button key={def.kind} type="button" className={`gallery-card${count ? ' is-active' : ''}`} title={def.description} onClick={() => add(def.kind)}>
              {thumbs[def.kind] ? <img className="gallery-thumb" src={thumbs[def.kind]} alt="" /> : <span className="gallery-thumb gallery-thumb-empty" />}
              <span>{def.label}</span>
              {count > 0 && <span className="gallery-count">{count} x toegevoegd</span>}
            </button>
          )
        })}
      </div>
    </Field>
  )
}

function EffectCard({ fx, index, total }: { fx: EffectLayer; index: number; total: number }) {
  const irises = useStore((s) => s.project.irises)
  const placements = useStore((s) => s.project.composition.placements)
  const selected = useStore((s) => s.ui.selection?.type === 'effect' && s.ui.selection.id === fx.id)
  const def = getEffect(fx.kind)
  if (!def) return null
  const placed = irises.filter((i) => placements.some((p) => p.irisId === i.id))
  const targetOptions: Option<string>[] = [{ value: 'all', label: 'Alle irissen' }, ...placed.map((i) => ({ value: i.id, label: i.name }))]
  const set = (recipe: (e: EffectLayer) => void) => updateEffect(fx.id, recipe)
  const sameKind = total > 1 ? ` (${index + 1})` : ''

  return (
    <div className={`item-card${fx.enabled ? '' : ' is-off'}`}>
      <Section collapsible defaultOpen={selected || total <= 2} title={`${def.label}${sameKind}${fx.enabled ? '' : ' (uit)'}`}>
        <Toggle label="Effect tonen" help="Zet dit effect tijdelijk uit zonder de instellingen kwijt te raken." checked={fx.enabled} onChange={(v) => set((e) => void (e.enabled = v))} />
        <Slider label="Sterkte" help="Hoe fel het effect is. Naar rechts wordt het feller." value={fx.strength} min={0} max={1} step={0.01} defaultValue={def.defaults.strength} format={pct} onChange={(v) => set((e) => void (e.strength = v))} />
        <Slider
          label="Grootte"
          help="Hoe ver het effect vanaf de iris reikt. Bij 2 komt het effect tot twee keer de straal van de iris, dus een halve iris buiten de rand."
          value={fx.size}
          min={1.1}
          max={6}
          step={0.05}
          defaultValue={def.defaults.size}
          format={(v) => `${v.toFixed(1)} x`}
          onChange={(v) => set((e) => void (e.size = v))}
        />
        <Toggle label="Kleuren van de iris gebruiken" help="Aan: het effect neemt aan elke kant de kleur van de iris over, dus een blauw met bruine iris geeft blauwe en bruine stralen. Uit: u kiest zelf een kleur." checked={fx.useIrisColors} onChange={(v) => set((e) => void (e.useIrisColors = v))} />
        {!fx.useIrisColors && <ColorField label="Kleur van het effect" help="Klik op het vlak om de kleur van dit effect te kiezen." value={fx.color} onChange={(v) => set((e) => void (e.color = v))} />}
        <Choice
          label="Plaats"
          help="Achter de iris: het effect komt alleen rondom de iris tevoorschijn. Voor de iris: het effect valt ook over de iris heen."
          value={fx.layer}
          options={[
            { value: 'behind', label: 'Achter de iris' },
            { value: 'front', label: 'Voor de iris' },
          ]}
          onChange={(v) => set((e) => void (e.layer = v))}
        />
        <Slider label="Dekking" help="Hoe doorzichtig het effect is. Bij 100 % is het volledig zichtbaar, lager wordt het zwakker." value={fx.opacity} min={0} max={1} step={0.01} defaultValue={def.defaults.opacity} format={pct} onChange={(v) => set((e) => void (e.opacity = v))} />
        {placed.length > 1 && (
          <Select
            label="Bij welke iris"
            help="Kies of dit effect rond alle irissen op het doek komt, of rond een bepaalde iris."
            value={targetOptions.some((o) => o.value === fx.target) ? fx.target : 'all'}
            options={targetOptions}
            onChange={(v) => set((e) => void (e.target = v))}
          />
        )}
        <Section advanced>
          <Button wide help="Geeft hetzelfde effect met een andere toevallige vorm: andere stralen, andere wolken. Klik net zo vaak tot het u bevalt." onClick={() => set((e) => void (e.seed = (e.seed + 1 + Math.floor(Math.random() * 997)) % 1000))}>
            Andere variatie
          </Button>
          {def.params.map((d) => (
            <Slider key={d.key} label={d.label} help={d.help} value={fx.params[d.key] ?? d.default} min={d.min} max={d.max} step={d.step} defaultValue={d.default} onChange={(v) => set((e) => void (e.params[d.key] = v))} />
          ))}
          <Select label="Manier van mengen" help="Hoe het effect met de achtergrond wordt gemengd. Oplichten is bijna altijd de beste keuze; op een lichte achtergrond kunt u Normaal proberen." value={fx.blend} options={BLEND_OPTIONS} onChange={(v) => set((e) => void (e.blend = v))} />
        </Section>
        <ButtonRow>
          <Button
            variant="danger"
            help="Haalt dit effect weg. Met Ongedaan maken krijgt u het terug."
            onClick={() => {
              useStore.getState().update((p) => void (p.composition.effects = p.composition.effects.filter((e) => e.id !== fx.id)))
              if (selected) useStore.getState().setUi({ selection: null })
            }}
          >
            Effect verwijderen
          </Button>
        </ButtonRow>
      </Section>
    </div>
  )
}

function EffectsSection() {
  const effects = useStore((s) => s.project.composition.effects)
  return (
    <Section title="Effecten">
      <EffectGallery />
      {effects.length === 0 && <Note>Er is nog geen effect toegevoegd. Klik hierboven op een plaatje om te beginnen, bijvoorbeeld op Gloed.</Note>}
      {effects.map((fx) => {
        const same = effects.filter((e) => e.kind === fx.kind)
        return <EffectCard key={fx.id} fx={fx} index={same.indexOf(fx)} total={same.length} />
      })}
    </Section>
  )
}

export function EnvironmentPanel() {
  return (
    <NeedsIris>
      <BackgroundSection />
      <EffectsSection />
      <NextStepButton to="composition" label="Verder naar stap 5: Compositie" />
    </NeedsIris>
  )
}
