// Draait LibRaw (WebAssembly) echt, in een worker, op een zelfgemaakt DNG-bestandje.
// Dit bewijst dat de aansturing klopt; een echt CR2-bestand van de EOS 450D is niet getest.

import { describe, expect, it } from 'vitest'
import { linearToSrgb } from '../core/geometry'
import { decodeRaw } from './raw'
import { makeDng } from './testDng'

const hasWorker = typeof Worker !== 'undefined'

describe.skipIf(!hasWorker)('RAW via LibRaw in een worker', () => {
  it('zet een DNG om naar 16-bit sRGB en leest camera en ISO', async () => {
    // Linkerhelft 25 % licht, rechterhelft 6,25 % licht (lineair, neutraal grijs).
    const dng = makeDng(64, 48, (x) => (x < 32 ? 16384 : 4096), 800)
    const copy = dng.slice()
    const { raster, iso, camera } = await decodeRaw(dng)
    expect(dng).toEqual(copy) // de bytes van de aanroeper blijven intact
    expect(raster.width).toBe(64)
    expect(raster.height).toBe(48)
    expect(raster.data.length).toBe(64 * 48 * 4)
    expect(iso).toBe(800)
    expect(camera).toBe('Canon EOS 450D')
    const px = (x: number, y: number) => [...raster.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)]
    const left = px(10, 20)
    const right = px(52, 20)
    const expectLeft = linearToSrgb(16384 / 65535) * 65535
    const expectRight = linearToSrgb(4096 / 65535) * 65535
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(left[c] - expectLeft)).toBeLessThan(200)
      expect(Math.abs(right[c] - expectRight)).toBeLessThan(200)
    }
    expect(left[3]).toBe(65535)
  }, 60_000)

  it('geeft een gewone Nederlandse melding bij een bestand dat geen RAW is', async () => {
    await expect(decodeRaw(new Uint8Array(2000))).rejects.toThrow(/RAW-bestand kon niet worden omgezet/)
  }, 60_000)
})
