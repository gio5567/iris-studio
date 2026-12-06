// Een bestand opslaan op de computer van de gebruiker.

import { isAbort } from './errors'

interface PickerType {
  description: string
  accept: Record<string, string[]>
}

interface FileHandleLike {
  name: string
  createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void>; abort?: () => Promise<void> }>
  remove?: () => Promise<void>
}

type SavePicker = (options: { suggestedName?: string; types?: PickerType[]; excludeAcceptAllOption?: boolean }) => Promise<FileHandleLike>

const KNOWN_TYPES: Record<string, PickerType> = {
  '.png': { description: 'PNG-afbeelding', accept: { 'image/png': ['.png'] } },
  '.jpg': { description: 'JPEG-afbeelding', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } },
  '.tif': { description: 'TIFF-afbeelding', accept: { 'image/tiff': ['.tif', '.tiff'] } },
  '.irisproject': { description: 'Iris Studio-project', accept: { 'application/octet-stream': ['.irisproject'] } },
}

/** Maak van een vrije naam een veilige bestandsnaam. */
export function safeFileName(name: string, fallback = 'iris'): string {
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  return cleaned || fallback
}

export interface SaveTarget {
  /** De naam die de gebruiker koos (of de voorgestelde naam bij een download). */
  name: string
  write: (blob: Blob) => Promise<void>
  /** Opruimen als er toch niets wordt opgeslagen. */
  discard: () => Promise<void>
}

function downloadTarget(suggestedName: string): SaveTarget {
  return {
    name: suggestedName,
    async write(blob) {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = suggestedName
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      a.remove()
      // Ruim op nadat de browser de download heeft kunnen starten.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    },
    async discard() {},
  }
}

/**
 * Vraag de gebruiker NU waar het bestand moet komen. Roep dit direct na de
 * klik aan en maak het bestand daarna pas: de browser staat het
 * opslaan-als-venster alleen toe kort na een klik. Geeft null terug als de
 * gebruiker het venster sluit zonder te kiezen.
 */
export async function chooseSaveTarget(suggestedName: string): Promise<SaveTarget | null> {
  const picker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  if (typeof picker !== 'function') return downloadTarget(suggestedName)
  const dot = suggestedName.lastIndexOf('.')
  const ext = dot >= 0 ? suggestedName.slice(dot).toLowerCase() : ''
  let handle: FileHandleLike
  try {
    handle = await picker({ suggestedName, types: KNOWN_TYPES[ext] ? [KNOWN_TYPES[ext]] : undefined })
  } catch (err) {
    if (isAbort(err)) return null
    // Het venster mag hier niet (bijvoorbeeld te lang na de klik): dan als download.
    return downloadTarget(suggestedName)
  }
  return {
    name: handle.name,
    async write(blob) {
      const writable = await handle.createWritable()
      try {
        await writable.write(blob)
        await writable.close()
      } catch (err) {
        await writable.abort?.().catch(() => {})
        throw err
      }
    },
    async discard() {
      // Het gekozen bestand bestaat al (leeg); haal het weer weg als dat kan.
      await handle.remove?.().catch(() => {})
    },
  }
}

/** Laat de gebruiker het bestand opslaan (opslaan-als-venster, anders een download). */
export async function saveBlobAs(blob: Blob, suggestedName: string): Promise<void> {
  const target = await chooseSaveTarget(suggestedName)
  if (!target) return // de gebruiker heeft het venster gesloten zonder te kiezen
  await target.write(blob)
}
