// Het importeren van begin tot eind, voor zover dat zonder browser kan
// (16-bit PNG, TIFF en RAW hebben geen canvas nodig).

import { beforeEach, describe, expect, it } from 'vitest'
import { assets } from '../core/assets'
import { defaultProject, useStore } from '../core/store'
import type { Raster } from '../core/types'
import { importFiles, importRaster, loadProjectFromBlob, saveProjectToBlob } from './index'
import { concatParts, encodeRasterPng } from './png'
import { makeDng } from './testDng'
import { encodeRasterTiff } from './tiff'

/** Een eenvoudig "oog": lichte achtergrond, donkere iris, zwarte pupil. */
function eyeRaster(width = 240, height = 160): Raster {
  const data = new Uint16Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const r = Math.hypot(x - width / 2, y - height / 2)
      const v = r < 18 ? 1500 : r < 60 ? 22000 + ((x * 7 + y * 13) % 900) : 56000
      const o = (y * width + x) * 4
      data[o] = v
      data[o + 1] = v + 300
      data[o + 2] = v + 700
      data[o + 3] = 65535
    }
  }
  return { width, height, data }
}

beforeEach(() => {
  assets.clear()
  useStore.getState().replaceProject(defaultProject())
  useStore.getState().setUi({ error: null, busy: null })
})

describe('importeren', () => {
  it('importRaster zet de pixels in assets en voegt foto en iris toe', async () => {
    const raster = eyeRaster()
    const irisId = await importRaster(raster, { name: 'Voorbeeld', width: raster.width, height: raster.height, bitDepth: 16, source: 'demo' })
    const { project, ui } = useStore.getState()
    expect(project.photos).toHaveLength(1)
    expect(project.irises).toHaveLength(1)
    expect(project.irises[0].id).toBe(irisId)
    expect(ui.activeIrisId).toBe(irisId)
    expect(ui.busy).toBeNull()
    expect(assets.getRaster(project.photos[0].id)).toBe(raster)
    const g = project.irises[0].geometry
    expect(g.iris.rx).toBeGreaterThan(0)
    expect(g.pupil.rx).toBeGreaterThan(0)
    // Is er een automatisch masker, dan staat het ook echt in assets.
    if (g.autoMaskId) expect(assets.getMask(g.autoMaskId)).toBeDefined()
    expect(project.composition.placements).toHaveLength(1)
  })

  it('importFiles opent 16-bit PNG en TIFF en slaat andere bestanden over met een melding', async () => {
    const raster = eyeRaster()
    const png = new File([concatParts(encodeRasterPng(raster, { sixteenBit: true }))], 'oog links.png')
    const tiff = new File(encodeRasterTiff(raster, { sixteenBit: true, dpi: 300 }), 'oog rechts.TIF')
    const letter = new File([new Uint8Array([1, 2, 3])], 'brief.docx')
    const ids = await importFiles([png, letter, tiff])
    const { project, ui } = useStore.getState()
    expect(ids).toHaveLength(2)
    expect(project.photos.map((p) => [p.name, p.source, p.bitDepth, p.width, p.height])).toEqual([
      ['oog links', 'png', 16, 240, 160],
      ['oog rechts', 'tiff', 16, 240, 160],
    ])
    for (const p of project.photos) expect(assets.getRaster(p.id)!.data).toEqual(raster.data)
    expect(ui.error).toMatch(/"brief\.docx" is geen foto die dit programma kan openen/)
    expect(ui.busy).toBeNull()
  })

  it.skipIf(typeof Worker === 'undefined')('importFiles opent een RAW-bestand met camera en ISO', async () => {
    const dng = makeDng(96, 64, (x, y) => (Math.hypot(x - 48, y - 32) < 20 ? 3000 : 30000), 200)
    const ids = await importFiles([new File([dng as Uint8Array<ArrayBuffer>], 'IMG_0042.dng')])
    const { project, ui } = useStore.getState()
    expect(ui.error).toBeNull()
    expect(ids).toHaveLength(1)
    expect(project.photos[0]).toMatchObject({ name: 'IMG_0042', source: 'raw', bitDepth: 16, width: 96, height: 64, iso: 200, camera: 'Canon EOS 450D' })
  }, 60_000)

  it('een geimporteerd project komt via het projectbestand exact terug', async () => {
    const raster = eyeRaster()
    await importRaster(raster, { name: 'Voorbeeld', width: raster.width, height: raster.height, bitDepth: 16, source: 'demo' })
    const project = useStore.getState().project
    const maskId = project.irises[0].geometry.autoMaskId
    const mask = maskId ? assets.getMask(maskId) : undefined
    const blob = await saveProjectToBlob(project)
    assets.clear()
    const back = await loadProjectFromBlob(blob)
    expect(back).toEqual(project)
    expect(assets.getRaster(project.photos[0].id)!.data).toEqual(raster.data)
    if (maskId) expect(assets.getMask(maskId)).toEqual(mask)
  })
})
