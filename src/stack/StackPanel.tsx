// Paneel "Scherpe delen samenvoegen" (focus stacking), getoond onder
// "Meer opties" van de stap Foto's openen.
import { useRef, useState } from 'react'
import { showError, useStore, withBusy } from '../core/store'
import type { PhotoMeta } from '../core/types'
import { ACCEPTED_EXTENSIONS, decodeFile, importRaster } from '../io'
import { Button, ButtonRow, Note, Toggle } from '../ui/controls'
import { focusStackFrames, StackError } from './index'

const MIN_PHOTOS = 2
const MAX_PHOTOS = 8

/** Fout bij het inlezen van een van de gekozen bestanden. */
class ReadError extends Error {}

function sameFile(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : ''
}

export function StackPanel() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [align, setAlign] = useState(true)
  const [note, setNote] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null)
  const busy = useStore((s) => s.ui.busy !== null)

  const addFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return
    const next = [...files]
    for (const f of Array.from(list)) if (!next.some((g) => sameFile(f, g))) next.push(f)
    if (next.length > MAX_PHOTOS) {
      setNote({ tone: 'warning', text: `U kunt hoogstens ${MAX_PHOTOS} foto's tegelijk samenvoegen. Alleen de eerste ${MAX_PHOTOS} zijn gekozen.` })
      next.length = MAX_PHOTOS
    } else {
      setNote(null)
    }
    setFiles(next)
  }

  const run = async () => {
    if (files.length < MIN_PHOTOS) {
      showError('Kies minstens twee foto\'s van hetzelfde oog om samen te voegen.')
      return
    }
    setNote(null)
    const chosen = files
    const metas: (Omit<PhotoMeta, 'id'> | undefined)[] = []
    try {
      const skipped = await withBusy(`${chosen.length} foto's samenvoegen tot een scherpe foto…`, async (setProgress) => {
        const result = await focusStackFrames(
          chosen.length,
          async (i) => {
            try {
              const decoded = await decodeFile(chosen[i])
              metas[i] = decoded.meta
              return decoded.raster
            } catch (err) {
              throw new ReadError(`De foto "${chosen[i].name}" kon niet worden geopend. ${errorText(err)}`.trim())
            }
          },
          { ownsFrames: true, loadShare: 0.35, params: { align }, onProgress: (f) => setProgress(Math.min(1, f)) },
        )
        setProgress(null)
        const first = metas.find((m) => m !== undefined)
        const earlier = useStore.getState().project.photos.filter((p) => p.source === 'stack').length
        await importRaster(result.raster, {
          name: earlier > 0 ? `Samengevoegd oog ${earlier + 1}` : 'Samengevoegd oog',
          width: result.raster.width,
          height: result.raster.height,
          bitDepth: 16,
          source: 'stack',
          iso: first?.iso,
          camera: first?.camera,
        })
        return chosen.filter((_, i) => result.frames[i] && !result.frames[i].used).map((f) => f.name)
      })
      setFiles([])
      if (skipped.length > 0) {
        setNote({
          tone: 'warning',
          text: `De foto's zijn samengevoegd, maar ${skipped.join(', ')} ${skipped.length === 1 ? 'is' : 'zijn'} niet gebruikt: ${skipped.length === 1 ? 'die paste' : 'die pasten'} niet op de andere foto's.`,
        })
      } else {
        setNote({ tone: 'success', text: 'De foto\'s zijn samengevoegd. Het resultaat staat als nieuwe foto in de lijst.' })
      }
    } catch (err) {
      if (err instanceof StackError && err.code === 'size') {
        const name = err.frameIndex !== undefined && chosen[err.frameIndex] ? `"${chosen[err.frameIndex].name}"` : 'Een van de foto\'s'
        showError(`${name} heeft een ander formaat dan de andere foto's. Kies alleen foto's die met dezelfde camera en dezelfde instellingen zijn gemaakt (allemaal liggend of allemaal staand).`)
      } else if (err instanceof StackError || err instanceof ReadError) {
        showError(err.message)
      } else {
        console.error(err)
        showError('Het samenvoegen is niet gelukt. Probeer het opnieuw, eventueel met minder foto\'s tegelijk.')
      }
    }
  }

  return (
    <>
      <Note>
        Bij een foto van heel dichtbij is vaak maar een deel van de iris scherp. Maakt u meerdere foto's van hetzelfde oog, elk op een iets andere plek scherpgesteld, dan voegt het programma ze
        hier samen tot één foto die overal scherp is.
      </Note>

      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        accept={ACCEPTED_EXTENSIONS.join(',')}
        onChange={(e) => {
          addFiles(e.target.files)
          e.target.value = ''
        }}
      />

      <Button
        wide
        onClick={() => inputRef.current?.click()}
        disabled={busy || files.length >= MAX_PHOTOS}
        help={`Kies ${MIN_PHOTOS} tot ${MAX_PHOTOS} foto's van hetzelfde oog. U kunt er meerdere tegelijk aanwijzen door de Ctrl-toets ingedrukt te houden, of deze knop nog een keer gebruiken om er foto's bij te kiezen.`}
      >
        {files.length === 0 ? 'Foto\'s van hetzelfde oog kiezen…' : 'Nog een foto erbij kiezen…'}
      </Button>

      {files.length > 0 && (
        <div style={{ display: 'grid', gap: 6, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius)', background: 'var(--surface-2)' }}>
          <strong style={{ fontSize: 15 }}>
            Gekozen: {files.length} {files.length === 1 ? 'foto' : 'foto\'s'}
          </strong>
          <ol style={{ margin: 0, paddingLeft: 24, fontSize: 15, color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
            {files.map((f) => (
              <li key={`${f.name}-${f.size}-${f.lastModified}`}>{f.name}</li>
            ))}
          </ol>
        </div>
      )}

      {files.length === 1 && <Note tone="warning">Kies nog minstens één foto erbij: samenvoegen kan vanaf twee foto's.</Note>}

      <Toggle
        label="Foto's eerst precies op elkaar leggen"
        help="Laat dit aan staan. Tussen twee foto's beweegt het oog altijd een klein beetje; het programma schuift de foto's daarom eerst precies over elkaar. Zet dit alleen uit als het resultaat er vreemd uitziet."
        checked={align}
        onChange={setAlign}
        disabled={busy}
      />

      <ButtonRow>
        <Button
          variant="primary"
          onClick={() => void run()}
          disabled={busy || files.length < MIN_PHOTOS}
          help="Voegt de gekozen foto's samen. Van elke plek wordt het scherpste stukje gebruikt. Het resultaat komt als nieuwe foto in de lijst; uw eigen foto's blijven ongewijzigd."
        >
          Samenvoegen tot één scherpe foto
        </Button>
        <Button variant="quiet" onClick={() => { setFiles([]); setNote(null) }} disabled={busy || files.length === 0} help="Maakt de lijst met gekozen foto's leeg, zodat u opnieuw kunt kiezen.">
          Lijst leegmaken
        </Button>
      </ButtonRow>

      {note && <Note tone={note.tone}>{note.text}</Note>}
    </>
  )
}
