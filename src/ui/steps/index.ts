// De zes stappen van de app. Wijzig dit bestand alleen vanuit de hoofdsessie.

import { HealOverlay } from '../../heal/HealOverlay'
import { CompositionOverlay } from '../overlays/CompositionOverlay'
import { CutoutOverlay } from '../overlays/CutoutOverlay'
import { CompositionPanel } from './CompositionStep'
import { CutoutPanel } from './CutoutStep'
import { EnhancePanel } from './EnhanceStep'
import { EnvironmentPanel } from './EnvironmentStep'
import { ExportPanel } from './ExportStep'
import { ImportPanel } from './ImportStep'
import type { StepDefinition } from './types'

export const STEPS: StepDefinition[] = [
  {
    id: 'import',
    number: 1,
    label: "Foto's openen",
    mode: 'photo',
    intro: "Hier opent u de foto's van de ogen waarmee u wilt werken.",
    howTo: [
      'Klik op "Foto\'s kiezen" of sleep de foto\'s vanuit een map naar dit venster.',
      'Elke foto verschijnt links in de lijst. Klik op een foto om die te bekijken.',
      'Het programma zoekt de iris in elke foto zelf op. In de volgende stap controleert u dat.',
    ],
    Panel: ImportPanel,
  },
  {
    id: 'cutout',
    number: 2,
    label: 'Iris uitsnijden',
    mode: 'photo',
    intro: 'Hier bepaalt u welk deel van de foto de iris is. Alles in het rood wordt weggehaald.',
    howTo: [
      'Controleer of de buitenste cirkel precies op de rand van de iris ligt en de binnenste op de rand van de pupil.',
      'Klopt het niet? Sleep een cirkel aan het midden om hem te verplaatsen, of aan een van de bolletjes om hem groter of kleiner te maken.',
      'Valt er een ooglid of vallen er wimpers over de iris? Kies het penseel en verf eroverheen.',
    ],
    Panel: CutoutPanel,
    Overlay: CutoutOverlay,
  },
  {
    id: 'enhance',
    number: 3,
    label: 'Verbeteren',
    mode: 'photo',
    intro: 'Hier maakt u de iris mooier: reflecties van de lamp weghalen, en kleur, licht en scherpte bijstellen.',
    howTo: [
      'Haal eerst de witte reflecties van de lamp weg met de knop "Reflecties zoeken" of met het herstelpenseel.',
      'Schuif daarna aan de regelaars tot de iris er goed uitziet. Begin met Structuur en Levendigheid.',
      'Houd de knop "Voor / na" ingedrukt om te zien hoe de foto was.',
    ],
    Panel: EnhancePanel,
    Overlay: HealOverlay,
  },
  {
    id: 'environment',
    number: 4,
    label: 'Omgeving',
    mode: 'composition',
    intro: 'Hier kiest u wat er om de iris heen komt: de achtergrond en effecten zoals een gloed of stralen.',
    howTo: [
      'Kies een achtergrond: zwart, een kleur, een kleurverloop of een eigen afbeelding.',
      'Voeg een effect toe door erop te klikken. U kunt meerdere effecten combineren.',
      'Stel per effect de sterkte, grootte en kleur in.',
    ],
    Panel: EnvironmentPanel,
    Overlay: CompositionOverlay,
  },
  {
    id: 'composition',
    number: 5,
    label: 'Compositie',
    mode: 'composition',
    intro: 'Hier bepaalt u het formaat van de afdruk en waar de irissen staan.',
    howTo: [
      'Kies het formaat van de afdruk.',
      'Kies een indeling: een iris, twee naast elkaar, twee die in elkaar overlopen, of meer.',
      'Sleep een iris om hem te verplaatsen. Sleep aan een hoekbolletje om hem groter of kleiner te maken.',
      'Voeg als u wilt een naam of datum toe.',
    ],
    Panel: CompositionPanel,
    Overlay: CompositionOverlay,
  },
  {
    id: 'export',
    number: 6,
    label: 'Opslaan',
    mode: 'composition',
    intro: 'Hier slaat u het eindresultaat op als bestand voor de drukker, en bewaart u het project om later verder te werken.',
    howTo: [
      'Controleer bij "Scherpte op dit formaat" of de afdruk scherp genoeg wordt.',
      'Klik op "Afbeelding opslaan" voor het bestand dat naar de drukker gaat.',
      'Klik op "Project bewaren" als u er later nog iets aan wilt veranderen.',
    ],
    Panel: ExportPanel,
  },
]

export function getStep(id: StepDefinition['id']): StepDefinition {
  return STEPS.find((s) => s.id === id) ?? STEPS[0]
}
