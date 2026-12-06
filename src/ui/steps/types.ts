import type { ComponentType } from 'react'
import type { StepId, ViewTransform } from '../../core/types'

/**
 * Een overlay ligt over het werkvenster en tekent handgrepen, penselen e.d.
 * - Teken met SVG of absolute gepositioneerde elementen in css-pixels.
 * - De laag zelf vangt geen muis; geef elementen die moeten reageren
 *   `pointerEvents: 'auto'` (of className "overlay-capture" voor een laag die
 *   het hele werkvenster dekt, zoals een penseel).
 * - Het werkvenster verschuift het beeld bij slepen op lege ruimte, met de
 *   middelste muisknop en met spatie + slepen; het muiswiel zoomt altijd.
 */
export interface OverlayProps {
  view: ViewTransform
  /** Grootte van het werkvenster in css-pixels. */
  width: number
  height: number
  /** Muispositie (clientX/clientY) naar scene-coordinaten. */
  toScene: (clientX: number, clientY: number) => [number, number]
}

export interface StepDefinition {
  id: StepId
  /** Volgnummer, 1..6. */
  number: number
  /** Korte naam in de stappenbalk. */
  label: string
  /** 'photo' = het werkvenster toont de foto van de actieve iris; 'composition' = het doek. */
  mode: 'photo' | 'composition'
  /** Een zin: wat doet u in deze stap. */
  intro: string
  /** Genummerde aanwijzingen, getoond bovenaan het paneel en in de uitleg. */
  howTo: string[]
  Panel: ComponentType
  Overlay?: ComponentType<OverlayProps>
}
