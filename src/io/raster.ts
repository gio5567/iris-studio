// Kleine hulpfuncties voor Rasters (RGBA, 16 bit, sRGB-gecodeerd).

import type { Raster } from '../core/types'

/** 16 bit naar 8 bit, precies de omkering van "x 257". */
export const TO8: Uint8Array = (() => {
  const lut = new Uint8Array(65536)
  for (let v = 0; v < 65536; v++) lut[v] = ((v + 128) / 257) | 0
  return lut
})()

/** Maak een Raster van 8-bit RGBA-pixels (elke waarde x 257). */
export function rasterFromRgba8(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Raster {
  const data = new Uint16Array(width * height * 4)
  const n = Math.min(data.length, rgba.length)
  for (let i = 0; i < n; i++) data[i] = rgba[i] * 257
  return { width, height, data }
}

/** true als nergens doorzichtigheid in zit. */
export function isOpaque(raster: Raster): boolean {
  const d = raster.data
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 65535) return false
  return true
}

/** true als elke waarde precies een 8-bit waarde x 257 is (dus zonder verlies als 8 bit te bewaren). */
export function isEightBitExact(raster: Raster): boolean {
  const d = raster.data
  for (let i = 0; i < d.length; i++) {
    const v = d[i]
    if ((v & 255) !== v >> 8) return false
  }
  return true
}

export const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
