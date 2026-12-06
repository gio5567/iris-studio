// Canon RAW (.CR2) inlezen met LibRaw (WebAssembly, pakket libraw-wasm).
//
// LibRaw draait in een eigen Web Worker (het bestand dist/worker.js van het
// pakket), zodat het venster niet bevriest. We praten rechtstreeks met die
// worker in plaats van via de klasse uit het pakket: zo hoeft de bundelaar het
// pakket niet te herschrijven en houden we zelf de regie over fouten en
// wachttijd. Het protocol is klein: { id, fn, args } heen, { id, out | error } terug.
//
// LET OP: dit pad is alleen geprobeerd met een zelfgemaakt DNG-bestandje, niet
// met een echt CR2-bestand van de EOS 450D.

import type { Raster } from '../core/types'
import { linearToSrgb } from '../core/geometry'
import { cameraName } from './exif'
import { IoError } from './errors'

/** Instellingen voor LibRaw: 16 bit, sRGB-kleuren, witbalans van de camera, niet automatisch ophelderen. */
export const LIBRAW_SETTINGS = {
  outputBps: 16,
  outputColor: 1,
  useCameraWb: true,
  noAutoBright: true,
  userQual: 3,
  highlight: 0,
} as const

export interface LibRawImage {
  width: number
  height: number
  colors: number
  bits: number
  data: Uint8Array | Uint16Array
}

export interface LibRawMeta {
  width?: number
  height?: number
  camera_make?: string
  camera_model?: string
  iso_speed?: number
}

/**
 * LibRaw levert de pixels met de toonkromme van BT.709 (macht 0,45, helling
 * 4,5; deze build negeert de gamma-instelling). Deze tabel zet dat om naar de
 * sRGB-kromme die een Raster hoort te hebben.
 */
export const BT709_TO_SRGB: Uint16Array = (() => {
  const lut = new Uint16Array(65536)
  for (let i = 0; i < 65536; i++) {
    const v = i / 65535
    // Dezelfde kromme als LibRaw/dcraw gebruikt (gamma 0,45 met helling 4,5), precies aansluitend.
    const linear = v < 0.0812428583 ? v / 4.5 : Math.pow((v + 0.0992968268) / 1.0992968268, 1 / 0.45)
    lut[i] = Math.round(Math.min(1, Math.max(0, linearToSrgb(linear))) * 65535)
  }
  return lut
})()

/** Zet het resultaat van LibRaw om naar een Raster. */
export function librawToRaster(img: LibRawImage): Raster {
  const { width, height, colors, bits } = img
  if (!(width > 0 && height > 0) || !img.data || (colors !== 1 && colors !== 3 && colors !== 4)) throw new Error('Onverwacht resultaat van LibRaw')
  const n = width * height
  let src: Uint8Array | Uint16Array = img.data
  let sixteen = bits === 16
  if (sixteen && src instanceof Uint8Array) {
    // 16 bit aangeleverd als losse bytes (laagste byte eerst).
    const u16 = new Uint16Array(n * colors)
    for (let i = 0; i < u16.length; i++) u16[i] = src[i * 2] | (src[i * 2 + 1] << 8)
    src = u16
  } else if (!sixteen && src instanceof Uint16Array) {
    sixteen = true
  }
  if (src.length < n * colors) throw new Error('LibRaw gaf te weinig pixels terug')
  const lut = BT709_TO_SRGB
  const out = new Uint16Array(n * 4)
  for (let i = 0; i < n; i++) {
    const s = i * colors
    const d = i * 4
    const r = sixteen ? src[s] : src[s] * 257
    if (colors === 1) {
      out[d] = out[d + 1] = out[d + 2] = lut[r]
    } else {
      out[d] = lut[r]
      out[d + 1] = lut[sixteen ? src[s + 1] : src[s + 1] * 257]
      out[d + 2] = lut[sixteen ? src[s + 2] : src[s + 2] * 257]
    }
    out[d + 3] = 65535
  }
  return { width, height, data: out }
}

export interface DecodedRaw {
  raster: Raster
  iso?: number
  camera?: string
}

function createLibRawWorker(): Worker {
  return new Worker(new URL('../../node_modules/libraw-wasm/dist/worker.js', import.meta.url), { type: 'module' })
}

const RAW_FAILED = 'Dit RAW-bestand kon niet worden omgezet. Het is misschien beschadigd, of van een camera die het programma niet kent. Tip: sla de foto in het programma van uw camera op als TIFF of JPEG en open die.'

/** Lees een RAW-bestand in. `createWorker` is alleen voor tests. */
export async function decodeRaw(bytes: Uint8Array, opts?: { timeoutMs?: number; createWorker?: () => Worker }): Promise<DecodedRaw> {
  if (typeof Worker === 'undefined') throw new IoError('RAW-bestanden openen lukt niet in deze browser. Gebruik een recente versie van Chrome, Edge of Firefox.')
  let worker: Worker
  try {
    worker = (opts?.createWorker ?? createLibRawWorker)()
  } catch (cause) {
    throw new IoError('Het onderdeel dat RAW-bestanden omzet kon niet worden gestart. Herlaad de pagina en probeer het opnieuw.', { cause })
  }

  let nextId = 0
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  const failAll = (err: Error) => {
    for (const p of pending.values()) p.reject(err)
    pending.clear()
  }
  worker.onmessage = (ev: MessageEvent) => {
    const msg = ev.data as { id?: number; out?: unknown; error?: string } | undefined
    const p = msg && typeof msg.id === 'number' ? pending.get(msg.id) : undefined
    if (!p) return
    pending.delete(msg!.id!)
    if (msg!.error) p.reject(new Error(String(msg!.error)))
    else p.resolve(msg!.out)
  }
  worker.onerror = (ev) => {
    ev.preventDefault?.()
    failAll(new Error(`LibRaw-worker: ${ev.message || 'onbekende fout'}`))
  }
  worker.onmessageerror = () => failAll(new Error('LibRaw-worker: bericht kon niet worden gelezen'))
  const call = <T>(fn: string, args: unknown[], transfer: Transferable[] = []) =>
    new Promise<T>((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      worker.postMessage({ id, fn, args }, transfer)
    })

  const timeoutMs = opts?.timeoutMs ?? 180_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('LibRaw: te lang geen antwoord')), timeoutMs)
  })

  try {
    const work = (async (): Promise<DecodedRaw> => {
      // Een eigen kopie meegeven, zodat de bytes van de aanroeper intact blijven.
      const copy = bytes.slice()
      await call<void>('open', [copy, LIBRAW_SETTINGS], [copy.buffer])
      let meta: LibRawMeta | undefined
      try {
        meta = await call<LibRawMeta | undefined>('metadata', [false])
      } catch {
        meta = undefined // zonder gegevens over camera en ISO kunnen we verder
      }
      const img = await call<LibRawImage | undefined>('imageData', [])
      if (!img || !img.data || !(img.width > 0) || !(img.height > 0)) throw new Error('LibRaw herkent het bestand niet')
      const raster = librawToRaster(img)
      const iso = meta && typeof meta.iso_speed === 'number' && meta.iso_speed > 0 ? Math.round(meta.iso_speed) : undefined
      const camera = meta ? cameraName(String(meta.camera_make ?? ''), String(meta.camera_model ?? '')) || undefined : undefined
      return { raster, iso, camera }
    })()
    return await Promise.race([work, timeout])
  } catch (cause) {
    if (cause instanceof IoError) throw cause
    console.error('RAW inlezen mislukt:', cause)
    throw new IoError(RAW_FAILED, { cause })
  } finally {
    if (timer) clearTimeout(timer)
    pending.clear()
    worker.terminate()
  }
}
