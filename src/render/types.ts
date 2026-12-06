// Contract van de WebGL2-weergave. De implementatie staat in ./renderer.ts.
// Wijzig dit bestand alleen vanuit de hoofdsessie.

import type { Id, Project, Raster, ViewTransform } from '../core/types'

export interface DrawPhotoOptions {
  project: Project
  irisId: Id
  view: ViewTransform
  /** Bewerkingen van stap 3 toepassen (false = de ruwe foto, voor "voor/na"). */
  applyAdjustments: boolean
  /**
   * Hoe de uitsnede wordt getoond:
   * - 'none'    de hele foto
   * - 'overlay' de hele foto, met het verborgen deel (buiten de iris, binnen
   *             de pupil, masker) als halfdoorzichtige rode waas
   * - 'cut'     alleen de uitgesneden iris op een donkere achtergrond
   */
  cutout: 'none' | 'overlay' | 'cut'
}

export interface DrawCompositionOptions {
  project: Project
  view: ViewTransform
  /** Teken de rand van het doek en maak alles daarbuiten donker. */
  showFrame: boolean
}

export interface RenderCompositionOptions {
  project: Project
  widthPx: number
  heightPx: number
  /**
   * Vervangende, al ontwikkelde irissen (zie DEVELOPED_MARGIN in core/types),
   * bijvoorbeeld opgeschaald. Sleutel: iris-id. Voor irissen in deze map slaat
   * de renderer zijn eigen ontwikkelstap over.
   */
  developedOverrides?: Map<Id, Raster>
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

export interface Renderer {
  /**
   * Teken de foto van een iris in het werkvenster (stappen 2 en 3).
   * Scene-eenheden van `view` zijn fotopixels.
   * De renderer leest de canvasgrootte zelf uit (canvas.width/height zijn al
   * in apparaatpixels gezet; `view` is in css-pixels, dus vermenigvuldig met
   * canvas.width / canvas.clientWidth).
   */
  drawPhoto(opts: DrawPhotoOptions): void

  /**
   * Teken de compositie in het werkvenster (stappen 4, 5 en 6).
   * Scene-eenheden van `view`: zie compSceneSize in core/geometry.
   */
  drawComposition(opts: DrawCompositionOptions): void

  /**
   * Render de compositie op volle resolutie voor export. Werkt in tegels,
   * zodat ook 60 x 90 cm op 300 dpi (ca. 7100 x 10600 px) lukt.
   */
  renderComposition(opts: RenderCompositionOptions): Promise<Raster>

  /**
   * Geef de ontwikkelde iris terug: vierkant, iris rechtgezet tot een cirkel
   * in het midden, bewerkingen en uitsnede (alpha) toegepast.
   * `size` is de zijde in pixels; standaard de eigen resolutie van de iris
   * (2 * DEVELOPED_MARGIN * gemiddelde irisstraal).
   */
  renderDevelopedIris(project: Project, irisId: Id, size?: number): Promise<Raster>

  /** Geef alle GPU-middelen vrij. */
  dispose(): void
}

export type CreateRenderer = (canvas: HTMLCanvasElement) => Renderer
