// Een fotobestand inlezen: JPEG, PNG, TIFF of Canon RAW (.CR2).

import type { PhotoMeta, PhotoSource, Raster } from '../core/types'
import { IoError } from './errors'
import { readJpegExif, readTiffExif, type ExifInfo } from './exif'
import { decodePngBytes, pngBitDepth } from './png'
import { decodeRaw } from './raw'
import { decodeTiffBytes } from './tiff'

export interface DecodedPhoto {
  raster: Raster
  meta: Omit<PhotoMeta, 'id'>
}

/** Bestandsextensies die de app kan openen, met punt, kleine letters. */
export const ACCEPTED_EXTENSIONS: string[] = ['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.cr2']

/** RAW-bestanden van andere camera's: niet beloofd, maar LibRaw kan ze meestal lezen. */
const OTHER_RAW_EXTENSIONS = ['.dng', '.nef', '.arw', '.cr3', '.crw', '.orf', '.rw2', '.raf', '.pef']

/** Meer dan dit aantal pixels past niet betrouwbaar in het geheugen van de browser. */
const MAX_PIXELS = 120_000_000

export type FileKind = 'jpeg' | 'png' | 'tiff' | 'raw' | 'unknown'

export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i).toLowerCase()
}

/** Bestandsnaam zonder map en zonder extensie. */
export function baseName(name: string): string {
  const file = name.split(/[\\/]/).pop() ?? name
  const i = file.lastIndexOf('.')
  return i > 0 ? file.slice(0, i) : file
}

/** Bepaal het soort bestand: eerst aan de inhoud, anders aan de naam. */
export function sniffKind(head: Uint8Array, name: string): FileKind {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg'
  if (pngBitDepth(head) > 0) return 'png'
  const ext = extensionOf(name)
  const tiffMagic = head.length >= 4 && ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 42 && head[3] === 0) || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && head[3] === 42))
  if (tiffMagic) {
    // Een CR2 is van buiten een TIFF, met "CR" op positie 8.
    if (head.length >= 10 && head[8] === 0x43 && head[9] === 0x52) return 'raw'
    if (ext === '.cr2' || OTHER_RAW_EXTENSIONS.includes(ext)) return 'raw'
    return 'tiff'
  }
  if (ext === '.cr2' || OTHER_RAW_EXTENSIONS.includes(ext)) return 'raw'
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg'
  if (ext === '.png') return 'png'
  if (ext === '.tif' || ext === '.tiff') return 'tiff'
  return 'unknown'
}

function checkSize(width: number, height: number, name: string) {
  if (!(width > 0 && height > 0)) throw new IoError(`De foto "${name}" bevat geen beeld.`)
  if (width * height > MAX_PIXELS) throw new IoError(`De foto "${name}" is te groot (${width} x ${height} beeldpunten). Maak de foto eerst kleiner.`)
}

/** Laat de browser het bestand uitpakken (JPEG, gewone PNG). Draait de foto zoals de camera aangaf. */
async function decodeWithBrowser(file: Blob, name: string): Promise<Raster> {
  if (typeof createImageBitmap === 'undefined') throw new IoError('Deze browser kan geen foto\'s inlezen. Gebruik een recente versie van Chrome, Edge of Firefox.')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default' })
  } catch (cause) {
    throw new IoError(`De foto "${name}" kon niet worden gelezen. Het bestand is misschien beschadigd.`, { cause })
  }
  try {
    const { width, height } = bitmap
    checkSize(width, height, name)
    const canvas: OffscreenCanvas | HTMLCanvasElement = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height })
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!ctx) throw new IoError(`De foto "${name}" is te groot voor deze browser.`)
    ctx.drawImage(bitmap, 0, 0)
    const data = new Uint16Array(width * height * 4)
    const rowsPerBand = Math.max(1, Math.floor((1 << 22) / width))
    for (let y0 = 0; y0 < height; y0 += rowsPerBand) {
      const rows = Math.min(rowsPerBand, height - y0)
      const src = ctx.getImageData(0, y0, width, rows).data
      const base = y0 * width * 4
      for (let i = 0; i < src.length; i++) data[base + i] = src[i] * 257
    }
    return { width, height, data }
  } finally {
    bitmap.close()
  }
}

/** Lees een fotobestand in (JPEG, PNG, TIFF of Canon RAW .CR2). */
export async function decodeFile(file: File): Promise<DecodedPhoto> {
  const name = file.name
  let buffer: ArrayBuffer
  try {
    buffer = await file.arrayBuffer()
  } catch (cause) {
    throw new IoError(`Het bestand "${name}" kon niet van de schijf worden gelezen.`, { cause })
  }
  const bytes = new Uint8Array(buffer)
  const kind = sniffKind(bytes.subarray(0, 32), name)

  let raster: Raster
  let bitDepth: 8 | 16 = 8
  let source: PhotoSource
  let exif: ExifInfo = {}

  if (kind === 'jpeg') {
    source = 'jpeg'
    raster = await decodeWithBrowser(file, name)
    exif = readJpegExif(bytes)
  } else if (kind === 'png') {
    source = 'png'
    if (pngBitDepth(bytes) === 16) {
      try {
        const png = decodePngBytes(bytes)
        raster = png.raster
        bitDepth = png.bitDepth
      } catch (cause) {
        throw new IoError(`De foto "${name}" kon niet worden gelezen. Het bestand is misschien beschadigd.`, { cause })
      }
    } else {
      raster = await decodeWithBrowser(file, name)
    }
  } else if (kind === 'tiff') {
    source = 'tiff'
    try {
      const tiff = decodeTiffBytes(buffer)
      raster = tiff.raster
      bitDepth = tiff.bitDepth
    } catch (cause) {
      console.error('TIFF inlezen mislukt:', cause)
      throw new IoError(`De foto "${name}" kon niet worden gelezen. Dit soort TIFF-bestand kent het programma niet, of het bestand is beschadigd.`, { cause })
    }
    exif = readTiffExif(bytes)
  } else if (kind === 'raw') {
    source = 'raw'
    bitDepth = 16
    const raw = await decodeRaw(bytes)
    raster = raw.raster
    exif = { iso: raw.iso, camera: raw.camera }
    if (!exif.camera || !exif.iso) {
      const fromTiff = readTiffExif(bytes)
      exif = { camera: exif.camera ?? fromTiff.camera, iso: exif.iso ?? fromTiff.iso }
    }
  } else {
    throw new IoError(`"${name}" is geen foto die dit programma kan openen. Kies een JPEG-, PNG-, TIFF- of Canon RAW-bestand (.CR2).`)
  }

  checkSize(raster.width, raster.height, name)
  const meta: Omit<PhotoMeta, 'id'> = { name: baseName(name), width: raster.width, height: raster.height, bitDepth, source }
  if (exif.iso) meta.iso = exif.iso
  if (exif.camera) meta.camera = exif.camera
  return { raster, meta }
}
