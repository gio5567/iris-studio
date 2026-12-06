// Gedeelde datatypes van Iris Studio. Dit bestand is het contract tussen alle
// onderdelen: wijzig het alleen vanuit de hoofdsessie.

export type Id = string

// ---------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------

/**
 * Een afbeelding in het geheugen.
 * - RGBA, 4 kanalen per pixel, rij voor rij, oorsprong linksboven.
 * - 16 bit per kanaal (0..65535), sRGB-gecodeerd (dus met gamma, niet lineair).
 * - Alpha is niet voorvermenigvuldigd; 65535 = volledig dekkend.
 * 8-bit bronnen worden opgerekt met x257.
 */
export interface Raster {
  width: number
  height: number
  data: Uint16Array
}

/** Eenkanaals masker, 0..255. De betekenis van 255 staat bij het gebruik. */
export interface Mask {
  width: number
  height: number
  data: Uint8Array
}

// ---------------------------------------------------------------------------
// Foto's en irissen
// ---------------------------------------------------------------------------

export type PhotoSource = 'jpeg' | 'png' | 'tiff' | 'raw' | 'stack' | 'demo'

/** Beschrijving van een geimporteerde foto. De pixels staan in assets onder `id`. */
export interface PhotoMeta {
  id: Id
  name: string
  width: number
  height: number
  /** Kleurdiepte van het bronbestand (8 voor JPEG, 16 voor RAW/TIFF-16). */
  bitDepth: 8 | 16
  source: PhotoSource
  iso?: number
  camera?: string
}

/** Ellips in fotopixels. `rotation` in radialen, tegen de klok in vanaf de x-as. */
export interface Ellipse {
  cx: number
  cy: number
  rx: number
  ry: number
  rotation: number
}

/** Een penseelstreek in fotopixels. */
export interface BrushStroke {
  /** 'add' = dit gebied verbergen (ooglid, wimpers); 'erase' = weer zichtbaar maken. */
  mode: 'add' | 'erase'
  /** Diameter in fotopixels. */
  size: number
  /** 0 = harde rand, 1 = heel zacht. */
  softness: number
  /** x0, y0, x1, y1, ... in fotopixels. */
  points: number[]
}

export interface IrisGeometry {
  iris: Ellipse
  pupil: Ellipse
  /** Zachtheid van de buitenrand als fractie van de irisstraal (0..0.3). */
  feather: number
  /** Zachtheid van de pupilrand als fractie van de pupilstraal (0..0.3). */
  pupilFeather: number
  /** Handmatige maskerstreken, toegepast na het automatische masker. */
  maskStrokes: BrushStroke[]
  /**
   * Automatisch masker van oogleden/wimpers: asset-id van een `Mask` die de
   * hele foto bestrijkt (mag een lagere resolutie hebben). 255 = verborgen.
   */
  autoMaskId?: Id
  /** false zodra de gebruiker de ellipsen met de hand heeft versleept. */
  autoDetected: boolean
}

/** Alle schuifregelaars van stap 3. Bereiken en standaarden: zie ADJUSTMENT_DEFS. */
export interface Adjustments {
  exposure: number
  contrast: number
  highlights: number
  shadows: number
  /** 0..100: ongelijk licht over de iris vlak trekken (schaduw van ooglid, lamp van een kant). */
  evenLight: number
  saturation: number
  vibrance: number
  clarity: number
  sharpen: number
  sharpenRadius: number
  denoise: number
  temperature: number
  tint: number
  /** 0..100: hoe sterk de pupil egaal zwart wordt gemaakt. */
  pupilBlack: number
}

/**
 * Het resultaat van een herstelbewerking (reflectie verwijderen): een stukje
 * vervangende pixels dat over de bronfoto heen ligt. Het `Raster` staat in
 * assets onder `assetId`; alpha bepaalt waar het de bron vervangt.
 */
export interface HealPatch {
  assetId: Id
  /** Positie van de linkerbovenhoek in fotopixels. */
  x: number
  y: number
  width: number
  height: number
}

export interface IrisItem {
  id: Id
  photoId: Id
  name: string
  geometry: IrisGeometry
  adjustments: Adjustments
  healPatches: HealPatch[]
  /**
   * true zodra "Automatisch verbeteren" een keer is toegepast (vanzelf bij het
   * openen van stap 3, of met de knop). Daarna gebeurt het niet meer vanzelf,
   * zodat "Alles terugzetten" ook echt terugzet.
   */
  autoEnhanced?: boolean
}

// ---------------------------------------------------------------------------
// Compositie
// ---------------------------------------------------------------------------

export type BlendMode = 'normal' | 'screen' | 'add' | 'multiply' | 'overlay' | 'lighten'

export interface GradientStop {
  /** 0..1 */
  pos: number
  color: string
}

export interface Background {
  kind: 'color' | 'gradient' | 'image'
  /** '#rrggbb' */
  color: string
  gradient: {
    type: 'linear' | 'radial'
    /** Graden, alleen voor linear. */
    angle: number
    stops: GradientStop[]
  }
  /** Asset-id van een Raster. */
  imageId?: Id
  imageFit: 'cover' | 'contain'
  /** 0..1: de afbeelding donkerder maken zodat de iris opvalt. */
  imageDim: number
  /** 0..1: de afbeelding vervagen. */
  imageBlur: number
}

export type EffectKind = 'glow' | 'rays' | 'nebula' | 'smoke' | 'water' | 'dust'

export interface EffectLayer {
  id: Id
  kind: EffectKind
  enabled: boolean
  /** Bij welke iris het effect hoort, of 'all' voor elke iris in beeld. */
  target: Id | 'all'
  /** Achter of voor de iris. */
  layer: 'behind' | 'front'
  /** 0..1 */
  strength: number
  /** Hoe ver het effect reikt, in irisstralen (1 = tot de irisrand). */
  size: number
  /** '#rrggbb', gebruikt als useIrisColors uit staat (of als tint). */
  color: string
  /** Kleuren van de iris zelf overnemen. */
  useIrisColors: boolean
  seed: number
  /** 0..1 */
  opacity: number
  blend: BlendMode
  /** Extra regelaars per effect; sleutels uit EffectDefinition.params. */
  params: Record<string, number>
}

/**
 * Een iris op het doek.
 * Posities zijn genormaliseerd: x 0..1 over de breedte, y 0..1 over de hoogte.
 */
export interface Placement {
  irisId: Id
  x: number
  y: number
  /** Diameter van de iris als fractie van de KORTE zijde van het doek. */
  size: number
  /** Radialen. */
  rotation: number
  /** 0..1 */
  opacity: number
  blend: BlendMode
  /**
   * Optionele zachte afsnijding voor in elkaar overlopende irissen. In het
   * lokale stelsel van de iris (eenheid: irisstraal): zichtbaar waar
   * dot(p, (cos angle, sin angle)) < offset, met een zachte overgang.
   */
  clip?: { angle: number; offset: number; softness: number }
}

export interface TextLayer {
  id: Id
  text: string
  font: string
  /** Letterhoogte als fractie van de korte zijde van het doek. */
  size: number
  color: string
  /** Genormaliseerd, het ankerpunt van de tekst. */
  x: number
  y: number
  align: 'left' | 'center' | 'right'
  opacity: number
  letterSpacing: number
}

export type TemplateId = 'single' | 'duo' | 'duo-merge' | 'trio' | 'grid' | 'free'

export interface Composition {
  widthCm: number
  heightCm: number
  template: TemplateId
  background: Background
  effects: EffectLayer[]
  placements: Placement[]
  texts: TextLayer[]
}

// ---------------------------------------------------------------------------
// Export en project
// ---------------------------------------------------------------------------

export interface ExportSettings {
  format: 'png' | 'jpeg' | 'tiff'
  dpi: number
  /** JPEG-kwaliteit 1..100. */
  quality: number
  /** 16-bit uitvoer voor PNG/TIFF. */
  sixteenBit: boolean
  /** Irissen opschalen als de resolutie te laag is voor het printformaat. */
  upscale: 'auto' | 'off'
}

export interface Project {
  version: 1
  name: string
  photos: PhotoMeta[]
  irises: IrisItem[]
  composition: Composition
  exportSettings: ExportSettings
}

// ---------------------------------------------------------------------------
// Bediening (niet opgeslagen, niet in ongedaan maken)
// ---------------------------------------------------------------------------

export type StepId = 'import' | 'cutout' | 'enhance' | 'environment' | 'composition' | 'export'

export type ToolId = 'pan' | 'geometry' | 'mask' | 'heal' | 'move'

export type Selection =
  | { type: 'placement'; id: Id }
  | { type: 'text'; id: Id }
  | { type: 'effect'; id: Id }
  | null

export interface UiState {
  step: StepId
  activeIrisId: Id | null
  tool: ToolId
  brush: { size: number; softness: number; mode: 'add' | 'erase' }
  /** Voor/na: true = toon de foto zonder bewerkingen. */
  compare: boolean
  /** Toon het masker als rode waas over de foto. */
  showMask: boolean
  selection: Selection
  /** Lopende zware taak; toont een voortgangsbalk. progress 0..1 of null. */
  busy: { label: string; progress: number | null } | null
  /** Ophogen om het beeld opnieuw passend te maken. */
  fitRequest: number
  /** Uitlegteksten onder elke optie tonen. */
  showHelp: boolean
  /** Laatste foutmelding voor de gebruiker, in gewoon Nederlands. */
  error: string | null
}

/** Schermtransformatie: scherm(css-px) = scene * scale + (tx, ty). */
export interface ViewTransform {
  scale: number
  tx: number
  ty: number
}

// ---------------------------------------------------------------------------
// Vaste gegevens
// ---------------------------------------------------------------------------

export interface AdjustmentDef {
  key: keyof Adjustments
  label: string
  help: string
  min: number
  max: number
  step: number
  default: number
  /** Staat onder "Meer opties". */
  advanced?: boolean
  group: 'licht' | 'kleur' | 'detail' | 'pupil'
}

export const ADJUSTMENT_DEFS: AdjustmentDef[] = [
  { key: 'exposure', label: 'Belichting', group: 'licht', min: -3, max: 3, step: 0.01, default: 0,
    help: 'Maakt de hele iris lichter (naar rechts) of donkerder (naar links).' },
  { key: 'contrast', label: 'Contrast', group: 'licht', min: -100, max: 100, step: 1, default: 0,
    help: 'Vergroot het verschil tussen lichte en donkere delen. Naar rechts wordt de iris krachtiger.' },
  { key: 'highlights', label: 'Lichte delen', group: 'licht', min: -100, max: 100, step: 1, default: 0, advanced: true,
    help: 'Past alleen de lichtste delen aan. Naar links haalt u te felle plekken terug.' },
  { key: 'shadows', label: 'Donkere delen', group: 'licht', min: -100, max: 100, step: 1, default: 0, advanced: true,
    help: 'Past alleen de donkerste delen aan. Naar rechts wordt er meer zichtbaar in het donker.' },
  { key: 'evenLight', label: 'Licht gelijkmaken', group: 'licht', min: 0, max: 100, step: 1, default: 0,
    help: 'Maakt de iris overal even licht. Gebruik dit als een kant van de iris donkerder is, bijvoorbeeld door de schaduw van het ooglid of een lamp van opzij.' },
  { key: 'saturation', label: 'Verzadiging', group: 'kleur', min: -100, max: 100, step: 1, default: 0,
    help: 'Maakt alle kleuren feller (naar rechts) of grijzer (naar links).' },
  { key: 'vibrance', label: 'Levendigheid', group: 'kleur', min: -100, max: 100, step: 1, default: 0,
    help: 'Versterkt vooral de fletse kleuren en laat kleuren die al fel zijn met rust. Geeft een natuurlijker resultaat dan Verzadiging.' },
  { key: 'temperature', label: 'Warmte', group: 'kleur', min: -100, max: 100, step: 1, default: 0, advanced: true,
    help: 'Witbalans: naar rechts wordt het beeld warmer (geler), naar links koeler (blauwer).' },
  { key: 'tint', label: 'Tint', group: 'kleur', min: -100, max: 100, step: 1, default: 0, advanced: true,
    help: 'Witbalans: corrigeert een groene (naar rechts) of paarse (naar links) zweem.' },
  { key: 'clarity', label: 'Structuur', group: 'detail', min: -100, max: 100, step: 1, default: 0,
    help: 'Laat de vezels en lijnen in de iris sterker uitkomen. Dit is de belangrijkste regelaar voor een sprekende iris.' },
  { key: 'sharpen', label: 'Verscherpen', group: 'detail', min: 0, max: 100, step: 1, default: 0,
    help: 'Maakt fijne details scherper. Te veel geeft een korrelig beeld.' },
  { key: 'sharpenRadius', label: 'Verscherpen: straal', group: 'detail', min: 0.5, max: 4, step: 0.1, default: 1.2, advanced: true,
    help: 'Hoe breed de randen zijn die worden verscherpt. Klein voor fijne vezels, groter voor een iets onscherpe foto.' },
  { key: 'denoise', label: 'Ruis verminderen', group: 'detail', min: 0, max: 100, step: 1, default: 0,
    help: 'Haalt korrel (ruis) uit de foto. Nodig bij foto\'s met een hoge ISO-waarde. Te veel maakt de iris glad.' },
  { key: 'pupilBlack', label: 'Pupil zwart maken', group: 'pupil', min: 0, max: 100, step: 1, default: 100,
    help: 'Maakt de pupil egaal zwart, zodat reflecties en vlekken in de pupil verdwijnen.' },
]

/** Printformaten in cm (breedte x hoogte). */
export const PRINT_SIZES: { label: string; widthCm: number; heightCm: number }[] = [
  { label: '20 x 20 cm', widthCm: 20, heightCm: 20 },
  { label: '30 x 30 cm', widthCm: 30, heightCm: 30 },
  { label: '40 x 40 cm', widthCm: 40, heightCm: 40 },
  { label: '50 x 70 cm (staand)', widthCm: 50, heightCm: 70 },
  { label: '70 x 50 cm (liggend)', widthCm: 70, heightCm: 50 },
  { label: '60 x 90 cm (staand)', widthCm: 60, heightCm: 90 },
  { label: '90 x 60 cm (liggend)', widthCm: 90, heightCm: 60 },
]

/**
 * Een "ontwikkelde iris" is een vierkant Raster waarin de iris is rechtgezet
 * tot een cirkel in het midden, met bewerkingen en uitsnede (alpha) toegepast.
 * Het vierkant beslaat DEVELOPED_MARGIN keer de irisstraal vanaf het midden,
 * dus irisstraal in pixels = zijde / (2 * DEVELOPED_MARGIN).
 */
export const DEVELOPED_MARGIN = 1.1
