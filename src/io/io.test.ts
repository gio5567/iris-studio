import { decode as fastPngDecode } from 'fast-png'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { defaultAdjustments, defaultGeometry, defaultPlacement, defaultProject } from '../core/store'
import { DEVELOPED_MARGIN } from '../core/types'
import type { ExportSettings, Mask, Project, Raster } from '../core/types'
import { baseName, sniffKind } from './decode'
import { encodeRaster } from './encode'
import { cameraName, readJpegExif, readTiffExif } from './exif'
import { readJpegDpi, setJpegDpi } from './jpeg'
import { concatParts, decodeMaskPng, decodePngBytes, encodeMaskPng, encodeRasterPng, pngBitDepth } from './png'
import { exportPixelSize, formatNumber, irisPrintDpi, irisPrintInfos, neededDevelopedSize, sharpnessOf } from './printMath'
import { loadProjectFromBlob, referencedAssetIds, saveProjectToBlob } from './project'
import { BT709_TO_SRGB, librawToRaster } from './raw'
import { safeFileName } from './save'
import { decodeTiffBytes, encodeRasterTiff } from './tiff'

/** Een Raster met willekeurige (maar herhaalbare) 16-bit waarden. */
function noiseRaster(width: number, height: number, opts: { opaque?: boolean; eightBit?: boolean; seed?: number } = {}): Raster {
  const data = new Uint16Array(width * height * 4)
  let s = opts.seed ?? 12345
  for (let i = 0; i < data.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    let v = s >>> 16
    if (opts.eightBit) v = (v >> 8) * 257
    data[i] = opts.opaque && i % 4 === 3 ? 65535 : v
  }
  // Zorg dat de uitersten erin zitten.
  data[0] = 0
  data[1] = 65535
  return { width, height, data }
}

const settings = (patch: Partial<ExportSettings>): ExportSettings => ({ format: 'png', dpi: 300, quality: 95, sixteenBit: true, upscale: 'auto', ...patch })

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer())
}

function hasChunk(png: Uint8Array, type: string): boolean {
  let o = 8
  while (o + 8 <= png.length) {
    const len = new DataView(png.buffer, png.byteOffset + o, 4).getUint32(0)
    if (String.fromCharCode(...png.subarray(o + 4, o + 8)) === type) return true
    o += 12 + len
  }
  return false
}

describe('PNG', () => {
  it('16 bit met alpha komt exact terug', async () => {
    const raster = noiseRaster(37, 23)
    const blob = await encodeRaster(raster, settings({ format: 'png', sixteenBit: true }))
    expect(blob.type).toBe('image/png')
    const back = decodePngBytes(await bytesOf(blob))
    expect(back.bitDepth).toBe(16)
    expect(back.raster.width).toBe(37)
    expect(back.raster.height).toBe(23)
    expect(back.raster.data).toEqual(raster.data)
  })

  it('16 bit zonder doorzichtigheid wordt RGB en komt exact terug', async () => {
    const raster = noiseRaster(64, 5, { opaque: true })
    const bytes = await bytesOf(await encodeRaster(raster, settings({ sixteenBit: true })))
    const png = fastPngDecode(bytes)
    expect(png.channels).toBe(3)
    expect(png.depth).toBe(16)
    expect(decodePngBytes(bytes).raster.data).toEqual(raster.data)
  })

  it('zet dpi en sRGB in het bestand', async () => {
    const bytes = await bytesOf(await encodeRaster(noiseRaster(8, 8, { opaque: true }), settings({ dpi: 300 })))
    expect(hasChunk(bytes, 'pHYs')).toBe(true)
    expect(hasChunk(bytes, 'sRGB')).toBe(true)
    const png = fastPngDecode(bytes)
    expect(png.resolution).toEqual({ x: 11811, y: 11811, unit: 1 })
    expect(decodePngBytes(bytes).dpi).toBeCloseTo(300, 1)
    const b240 = await bytesOf(await encodeRaster(noiseRaster(8, 8), settings({ dpi: 240 })))
    expect(decodePngBytes(b240).dpi).toBeCloseTo(240, 1)
  })

  it('8 bit rondt af naar de dichtstbijzijnde waarde', async () => {
    const raster = noiseRaster(31, 17, { opaque: true })
    const bytes = await bytesOf(await encodeRaster(raster, settings({ sixteenBit: false })))
    expect(pngBitDepth(bytes)).toBe(8)
    const back = decodePngBytes(bytes)
    expect(back.bitDepth).toBe(8)
    for (let i = 0; i < raster.data.length; i++) expect(back.raster.data[i]).toBe(Math.round(raster.data[i] / 257) * 257)
  })

  it('werkt ook bij meer dan een band (grote afbeelding)', () => {
    const raster = noiseRaster(700, 500, { opaque: true, seed: 7 })
    const seen: number[] = []
    const bytes = concatParts(encodeRasterPng(raster, { sixteenBit: true, onProgress: (f) => seen.push(f) }))
    expect(seen.length).toBeGreaterThan(1)
    expect(seen[seen.length - 1]).toBe(1)
    expect(decodePngBytes(bytes).raster.data).toEqual(raster.data)
  })

  it('maskers komen exact terug', () => {
    const mask: Mask = { width: 19, height: 11, data: new Uint8Array(19 * 11).map((_, i) => (i * 37) & 255) }
    const back = decodeMaskPng(encodeMaskPng(mask))
    expect(back).toEqual(mask)
  })
})

describe('TIFF', () => {
  it('16 bit RGB komt exact terug via utif2, met dpi', async () => {
    const raster = noiseRaster(33, 21, { opaque: true })
    const blob = await encodeRaster(raster, settings({ format: 'tiff', sixteenBit: true, dpi: 300 }))
    expect(blob.type).toBe('image/tiff')
    const back = decodeTiffBytes(await blob.arrayBuffer())
    expect(back.bitDepth).toBe(16)
    expect(back.dpi).toBeCloseTo(300, 3)
    expect(back.raster.width).toBe(33)
    expect(back.raster.height).toBe(21)
    expect(back.raster.data).toEqual(raster.data)
  })

  it('16 bit met alpha komt exact terug', () => {
    const raster = noiseRaster(12, 9)
    const back = decodeTiffBytes(concatParts(encodeRasterTiff(raster, { sixteenBit: true, dpi: 150 })).buffer)
    expect(back.dpi).toBeCloseTo(150, 3)
    expect(back.raster.data).toEqual(raster.data)
  })

  it('8 bit komt terug als afgeronde waarden', () => {
    const raster = noiseRaster(15, 15, { opaque: true })
    const back = decodeTiffBytes(concatParts(encodeRasterTiff(raster, { sixteenBit: false, dpi: 300 })).buffer)
    expect(back.bitDepth).toBe(8)
    for (let i = 0; i < raster.data.length; i++) expect(back.raster.data[i]).toBe(Math.round(raster.data[i] / 257) * 257)
  })

  it('schrijft de resolutie als punten per inch', () => {
    const bytes = concatParts(encodeRasterTiff(noiseRaster(4, 4, { opaque: true }), { sixteenBit: true, dpi: 300 }))
    const dv = new DataView(bytes.buffer)
    const ifd = dv.getUint32(4, true)
    const tags = new Map<number, number>()
    for (let i = 0; i < dv.getUint16(ifd, true); i++) tags.set(dv.getUint16(ifd + 2 + i * 12, true), ifd + 2 + i * 12)
    const xres = dv.getUint32(tags.get(282)! + 8, true)
    expect(dv.getUint32(xres, true) / dv.getUint32(xres + 4, true)).toBe(300)
    expect(dv.getUint16(tags.get(296)! + 8, true)).toBe(2)
    expect(tags.has(283)).toBe(true)
  })
})

describe('JPEG-dpi', () => {
  it('past een bestaande JFIF-kop aan', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])
    const out = setJpegDpi(jpeg, 300)
    expect(out.length).toBe(jpeg.length)
    expect(readJpegDpi(out)).toBe(300)
    expect(readJpegDpi(jpeg)).toBeUndefined()
  })

  it('voegt een JFIF-kop toe als die ontbreekt', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0, 2, 0xff, 0xd9])
    const out = setJpegDpi(jpeg, 240)
    expect(out.length).toBe(jpeg.length + 18)
    expect(readJpegDpi(out)).toBe(240)
    expect([...out.subarray(20)]).toEqual([0xff, 0xdb, 0, 2, 0xff, 0xd9])
  })
})

describe('bestandssoort en gegevens', () => {
  it('herkent bestanden aan inhoud en naam', () => {
    expect(sniffKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe1]), 'a.png')).toBe('jpeg')
    expect(sniffKind(new Uint8Array([0x49, 0x49, 42, 0, 16, 0, 0, 0, 0x43, 0x52, 2, 0]), 'IMG_0001.TIF')).toBe('raw')
    expect(sniffKind(new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0]), 'scan.tif')).toBe('tiff')
    expect(sniffKind(new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 0]), 'scan.tiff')).toBe('tiff')
    expect(sniffKind(new Uint8Array(4), 'IMG_1234.CR2')).toBe('raw')
    expect(sniffKind(new Uint8Array(4), 'brief.docx')).toBe('unknown')
    expect(baseName('C:\\foto\\IMG_1234.CR2')).toBe('IMG_1234')
  })

  it('leest camera en ISO uit EXIF', () => {
    // TIFF: IFD0 met Make, Model en een verwijzing naar de EXIF-IFD met de ISO-waarde.
    const b = new Uint8Array(120)
    const dv = new DataView(b.buffer)
    b.set([0x49, 0x49, 42, 0, 8, 0, 0, 0])
    dv.setUint16(8, 3, true)
    const entry = (i: number, tag: number, type: number, count: number, value: number) => {
      const o = 10 + i * 12
      dv.setUint16(o, tag, true)
      dv.setUint16(o + 2, type, true)
      dv.setUint32(o + 4, count, true)
      if (type === 3) dv.setUint16(o + 8, value, true)
      else dv.setUint32(o + 8, value, true)
    }
    entry(0, 271, 2, 6, 60)
    entry(1, 272, 2, 15, 70)
    entry(2, 34665, 4, 1, 90)
    b.set(new TextEncoder().encode('Canon\0'), 60)
    b.set(new TextEncoder().encode('Canon EOS 450D\0'), 70)
    dv.setUint16(90, 1, true)
    dv.setUint16(92, 34855, true)
    dv.setUint16(94, 3, true)
    dv.setUint32(96, 1, true)
    dv.setUint16(100, 400, true)
    expect(readTiffExif(b)).toEqual({ camera: 'Canon EOS 450D', iso: 400 })

    const jpeg = new Uint8Array(4 + 8 + b.length + 2)
    jpeg.set([0xff, 0xd8, 0xff, 0xe1, (b.length + 8) >> 8, (b.length + 8) & 255, 0x45, 0x78, 0x69, 0x66, 0, 0])
    jpeg.set(b, 12)
    expect(readJpegExif(jpeg)).toEqual({ camera: 'Canon EOS 450D', iso: 400 })
    expect(readTiffExif(new Uint8Array(50))).toEqual({})
    expect(cameraName('Canon', 'EOS 450D')).toBe('Canon EOS 450D')
    expect(cameraName('NIKON CORPORATION', 'NIKON D90')).toBe('NIKON D90')
  })

  it('maakt veilige bestandsnamen', () => {
    expect(safeFileName('Oog van: Jan / Piet?')).toBe('Oog van Jan Piet')
    expect(safeFileName('  ...  ', 'iris')).toBe('iris')
  })
})

describe('RAW (omzetting van het LibRaw-resultaat)', () => {
  it('zet de BT.709-kromme om naar sRGB', () => {
    expect(BT709_TO_SRGB[0]).toBe(0)
    expect(BT709_TO_SRGB[65535]).toBe(65535)
    // 25 % licht: BT.709 geeft 0,490 en sRGB hoort 0,537 te zijn.
    expect(BT709_TO_SRGB[32100] / 65535).toBeCloseTo(0.537, 2)
    for (let i = 1; i < 65536; i++) expect(BT709_TO_SRGB[i]).toBeGreaterThanOrEqual(BT709_TO_SRGB[i - 1])
  })

  it('maakt van 16-bit RGB een dekkend Raster', () => {
    const r = librawToRaster({ width: 2, height: 1, colors: 3, bits: 16, data: new Uint16Array([0, 65535, 32100, 65535, 0, 0]) })
    expect([...r.data]).toEqual([0, 65535, BT709_TO_SRGB[32100], 65535, 65535, 0, 0, 65535])
    const asBytes = librawToRaster({ width: 1, height: 1, colors: 3, bits: 16, data: new Uint8Array([0xff, 0xff, 0, 0, 0xff, 0xff]) })
    expect([...asBytes.data]).toEqual([65535, 0, 65535, 65535])
    const eight = librawToRaster({ width: 1, height: 1, colors: 3, bits: 8, data: new Uint8Array([255, 0, 255]) })
    expect([...eight.data]).toEqual([65535, 0, 65535, 65535])
    expect(() => librawToRaster({ width: 0, height: 0, colors: 3, bits: 16, data: new Uint16Array(0) })).toThrow()
  })
})

describe('projectbestand', () => {
  function sampleProject() {
    const rasters = new Map<string, Raster>()
    const masks = new Map<string, Mask>()
    const project: Project = defaultProject()
    project.name = 'Ogen van Anna'
    const photos = [
      { id: 'photo_a', raster: noiseRaster(40, 30, { opaque: true, seed: 1 }), bitDepth: 16 as const },
      { id: 'photo_b', raster: noiseRaster(25, 35, { opaque: true, eightBit: true, seed: 2 }), bitDepth: 8 as const },
    ]
    photos.forEach((p, i) => {
      rasters.set(p.id, p.raster)
      project.photos.push({ id: p.id, name: `Foto ${i}`, width: p.raster.width, height: p.raster.height, bitDepth: p.bitDepth, source: i ? 'jpeg' : 'raw', iso: 200, camera: 'Canon EOS 450D' })
      const geometry = defaultGeometry(p.raster)
      geometry.autoMaskId = `mask_${i}`
      geometry.maskStrokes.push({ mode: 'add', size: 12, softness: 0.5, points: [1, 2, 3, 4.5] })
      masks.set(`mask_${i}`, { width: 10, height: 8, data: new Uint8Array(80).map((_, k) => (k * (i + 3)) & 255) })
      project.irises.push({ id: `iris_${i}`, photoId: p.id, name: `Iris ${i + 1}`, geometry, adjustments: { ...defaultAdjustments(), clarity: 40 }, healPatches: [] })
      project.composition.placements.push({ ...defaultPlacement(`iris_${i}`), x: 0.3 + i * 0.4 })
    })
    rasters.set('patch_1', noiseRaster(9, 7, { seed: 3 }))
    project.irises[0].healPatches.push({ assetId: 'patch_1', x: 5, y: 6, width: 9, height: 7 })
    rasters.set('bg_1', noiseRaster(16, 16, { opaque: true, seed: 4 }))
    project.composition.background.kind = 'image'
    project.composition.background.imageId = 'bg_1'
    rasters.set('niet_gebruikt', noiseRaster(4, 4))
    return { project, rasters, masks }
  }

  it('bewaart en opent alles exact', async () => {
    const { project, rasters, masks } = sampleProject()
    expect(referencedAssetIds(project).rasters.sort()).toEqual(['bg_1', 'patch_1', 'photo_a', 'photo_b'])
    const progress: number[] = []
    const blob = await saveProjectToBlob(project, { getRaster: (id) => rasters.get(id), getMask: (id) => masks.get(id), onProgress: (f) => progress.push(f) })
    expect(progress[progress.length - 1]).toBe(1)

    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    expect(Object.keys(files).sort()).toEqual(['masks/0.png', 'masks/1.png', 'project.json', 'rasters/0.png', 'rasters/1.png', 'rasters/2.png', 'rasters/3.png'])

    const gotRasters = new Map<string, Raster>()
    const gotMasks = new Map<string, Mask>()
    const back = await loadProjectFromBlob(blob, { putRaster: (id, r) => gotRasters.set(id, r), putMask: (id, m) => gotMasks.set(id, m) })
    expect(back).toEqual(project)
    expect([...gotRasters.keys()].sort()).toEqual(['bg_1', 'patch_1', 'photo_a', 'photo_b'])
    for (const [id, r] of gotRasters) {
      const original = rasters.get(id)!
      expect(r.width).toBe(original.width)
      expect(r.height).toBe(original.height)
      expect(r.data).toEqual(original.data)
    }
    expect([...gotMasks.keys()].sort()).toEqual(['mask_0', 'mask_1'])
    for (const [id, m] of gotMasks) expect(m).toEqual(masks.get(id))
  })

  it('werkt standaard met de assets van de app', async () => {
    const { assets } = await import('../core/assets')
    const { project, rasters, masks } = sampleProject()
    for (const [id, r] of rasters) assets.putRaster(id, r)
    for (const [id, m] of masks) assets.putMask(id, m)
    const blob = await saveProjectToBlob(project)
    assets.clear()
    const back = await loadProjectFromBlob(blob)
    expect(back).toEqual(project)
    expect(assets.getRaster('photo_a')!.data).toEqual(rasters.get('photo_a')!.data)
    expect(assets.getRaster('patch_1')!.data).toEqual(rasters.get('patch_1')!.data)
    expect(assets.getMask('mask_1')).toEqual(masks.get('mask_1'))
    expect(assets.has('niet_gebruikt')).toBe(false)
    assets.clear()
  })

  it('weigert andere bestanden met een duidelijke melding', async () => {
    await expect(loadProjectFromBlob(new Blob([new Uint8Array([1, 2, 3, 4])]))).rejects.toThrow(/geen projectbestand/)
    const { zipSync, strToU8 } = await import('fflate')
    const other = zipSync({ 'project.json': strToU8('{"format":"iets anders"}') }) as Uint8Array<ArrayBuffer>
    await expect(loadProjectFromBlob(new Blob([other]))).rejects.toThrow(/geen projectbestand/)
  })
})

describe('scherpte op het printformaat', () => {
  const iris = { geometry: { ...defaultGeometry({ width: 4272, height: 2848 }), iris: { cx: 2136, cy: 1424, rx: 1160, ry: 1140, rotation: 0 } } }

  it('rekent de werkelijke dpi uit', () => {
    // 2300 px brede iris, 21 cm groot afgedrukt (70 % van 30 cm): 2300 / (21 / 2,54) = 278 dpi
    const comp = { widthCm: 30, heightCm: 30 }
    expect(irisPrintDpi(iris, comp, { size: 0.7 })).toBeCloseTo(2300 / (21 / 2.54), 6)
    // Op 60 x 90 cm met 70 %: 42 cm -> 139 dpi, te weinig
    const big = irisPrintDpi(iris, { widthCm: 60, heightCm: 90 }, { size: 0.7 })
    expect(big).toBeCloseTo(139.1, 1)
    expect(sharpnessOf(big)).toBe('low')
    expect(sharpnessOf(150)).toBe('good')
    expect(sharpnessOf(278)).toBe('fine')
  })

  it('rekent de bestandsgrootte en de benodigde irisgrootte uit', () => {
    expect(exportPixelSize({ widthCm: 30, heightCm: 30 }, 300)).toEqual({ widthPx: 3543, heightPx: 3543 })
    expect(exportPixelSize({ widthCm: 60, heightCm: 90 }, 300)).toEqual({ widthPx: 7087, heightPx: 10630 })
    expect(neededDevelopedSize({ widthCm: 30, heightCm: 30 }, { size: 0.7 }, 300)).toBe(Math.ceil(0.7 * 3543 * DEVELOPED_MARGIN))
  })

  it('geeft per geplaatste iris aan of vergroten nodig is', () => {
    const project = defaultProject()
    project.irises.push({ id: 'i1', photoId: 'p1', name: 'Links', geometry: iris.geometry, adjustments: defaultAdjustments(), healPatches: [] })
    project.irises.push({ id: 'i2', photoId: 'p2', name: 'Niet geplaatst', geometry: iris.geometry, adjustments: defaultAdjustments(), healPatches: [] })
    project.composition.placements.push({ ...defaultPlacement('i1'), size: 0.3 }, { ...defaultPlacement('i1'), size: 0.7 })
    const small = irisPrintInfos(project, 300)
    expect(small).toHaveLength(1)
    expect(small[0].diameterCm).toBeCloseTo(21, 6)
    expect(small[0].nativeSize).toBe(2530)
    expect(small[0].neededSize).toBe(2729)
    expect(small[0].needsUpscale).toBe(true)
    expect(small[0].sharpness).toBe('fine')
    expect(irisPrintInfos(project, 150)[0].needsUpscale).toBe(false)
  })

  it('schrijft getallen met een komma', () => {
    expect(formatNumber(29.7, 1)).toBe('29,7')
    expect(formatNumber(30, 1)).toBe('30')
    expect(formatNumber(278.4)).toBe('278')
  })
})
