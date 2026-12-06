// Afspraak tussen de app en het Windows-programma eromheen (desktop/main.cjs en
// desktop/preload.cjs). In de browser (ontwikkelen) bestaat window.irisDesktop
// niet; dan is er geen update-knop.

/** Antwoord op "is er een nieuwe versie?". */
export type UpdateCheck =
  /** Deze versie is de nieuwste. */
  | { status: 'actueel'; current: string }
  /** Er staat een nieuwere versie klaar. `notes` is de uitleg bij die versie (mag leeg zijn). */
  | { status: 'beschikbaar'; current: string; latest: string; notes: string }
  /** Controleren lukte niet, bijvoorbeeld omdat er geen internet is. */
  | { status: 'mislukt'; current: string }

export interface IrisDesktop {
  /** Versie van het geinstalleerde programma, bijvoorbeeld "1.0.0". */
  version: string
  /** Vraagt (alleen op verzoek van de gebruiker) of er een nieuwe versie is. */
  checkForUpdate(): Promise<UpdateCheck>
  /**
   * Haalt de nieuwe versie op en start de installatie. `onProgress` krijgt een
   * getal van 0 tot 1 tijdens het ophalen. Lukt het, dan sluit het programma
   * vanzelf en start het daarna opnieuw op; de belofte komt dan terug met true.
   * Bij false is er niets veranderd.
   */
  installUpdate(onProgress: (fraction: number) => void): Promise<boolean>
}

declare global {
  interface Window {
    irisDesktop?: IrisDesktop
  }
}

export const getDesktop = (): IrisDesktop | undefined => (typeof window === 'undefined' ? undefined : window.irisDesktop)
