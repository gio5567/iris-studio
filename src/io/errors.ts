// Fouten met een melding die zo aan de gebruiker getoond kan worden.

/** Een fout met een uitleg in gewoon Nederlands, bedoeld voor showError. */
export class IoError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'IoError'
  }
}

/** true als de fout betekent dat de gebruiker (of de app) de taak heeft afgebroken. */
export function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError'
}

export function abortError(): Error {
  const e = new Error('Afgebroken')
  e.name = 'AbortError'
  return e
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
}

/** Geef de browser even de tijd om het scherm bij te werken. */
export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Wacht op een taak, maar stop direct met wachten als er wordt afgebroken.
 * (De taak zelf loopt op de achtergrond mogelijk nog even door; het resultaat
 * wordt dan weggegooid.)
 */
export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(abortError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}
