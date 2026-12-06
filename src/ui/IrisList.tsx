// De lijst met geladen foto's aan de linkerkant. Eigendom van de hoofdsessie.

import { useEffect, useRef } from 'react'
import { assets, useAssetsVersion } from '../core/assets'
import { useStore } from '../core/store'
import type { Id } from '../core/types'

const THUMB = 144

function Thumb({ photoId }: { photoId: Id }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const version = useAssetsVersion()
  useEffect(() => {
    const canvas = ref.current
    const raster = assets.getRaster(photoId)
    if (!canvas || !raster) return
    const scale = Math.max(THUMB / raster.width, THUMB / raster.height)
    const img = new ImageData(THUMB, THUMB)
    const ox = (raster.width - THUMB / scale) / 2
    const oy = (raster.height - THUMB / scale) / 2
    for (let y = 0; y < THUMB; y++) {
      const sy = Math.min(raster.height - 1, Math.max(0, Math.floor(oy + y / scale)))
      for (let x = 0; x < THUMB; x++) {
        const sx = Math.min(raster.width - 1, Math.max(0, Math.floor(ox + x / scale)))
        const s = (sy * raster.width + sx) * 4
        const d = (y * THUMB + x) * 4
        img.data[d] = raster.data[s] >> 8
        img.data[d + 1] = raster.data[s + 1] >> 8
        img.data[d + 2] = raster.data[s + 2] >> 8
        img.data[d + 3] = 255
      }
    }
    canvas.getContext('2d')!.putImageData(img, 0, 0)
  }, [photoId, version])
  return <canvas ref={ref} width={THUMB} height={THUMB} className="thumb" />
}

export function IrisList() {
  const irises = useStore((s) => s.project.irises)
  const activeId = useStore((s) => s.ui.activeIrisId)
  const fitRequest = useStore((s) => s.ui.fitRequest)
  const setUi = useStore((s) => s.setUi)
  return (
    <aside className="irislist" aria-label="Geladen foto's">
      <h2>Foto's</h2>
      {irises.length === 0 && <p className="irislist-empty">Nog geen foto's geopend.</p>}
      <ul>
        {irises.map((iris) => (
          <li key={iris.id}>
            <button type="button" className={`iris-card${iris.id === activeId ? ' is-active' : ''}`} aria-pressed={iris.id === activeId} onClick={() => setUi({ activeIrisId: iris.id, fitRequest: fitRequest + 1 })}>
              <Thumb photoId={iris.photoId} />
              <span>{iris.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  )
}
