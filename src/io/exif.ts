// Leest een paar gegevens (camera, ISO) uit de EXIF-gegevens van een JPEG of TIFF.
// Bewust klein en voorzichtig: bij twijfel geeft het gewoon niets terug.

export interface ExifInfo {
  camera?: string
  iso?: number
}

/** Lees camera en ISO uit een TIFF-structuur die op `start` begint. */
export function readTiffExif(bytes: Uint8Array, start = 0): ExifInfo {
  const info: ExifInfo = {}
  try {
    if (bytes.length < start + 8) return info
    const dv = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.length - start)
    const order = dv.getUint16(0)
    if (order !== 0x4949 && order !== 0x4d4d) return info
    const le = order === 0x4949
    if (dv.getUint16(2, le) !== 42) return info

    const readIfd = (offset: number, onEntry: (tag: number, type: number, count: number, valueAt: number) => void) => {
      if (offset <= 0 || offset + 2 > dv.byteLength) return
      const count = dv.getUint16(offset, le)
      for (let i = 0; i < count && i < 500; i++) {
        const o = offset + 2 + i * 12
        if (o + 12 > dv.byteLength) return
        const type = dv.getUint16(o + 2, le)
        const n = dv.getUint32(o + 4, le)
        const unit = type === 3 ? 2 : type === 4 ? 4 : type === 5 ? 8 : 1
        const valueAt = unit * n > 4 ? dv.getUint32(o + 8, le) : o + 8
        onEntry(dv.getUint16(o, le), type, n, valueAt)
      }
    }
    const text = (at: number, n: number): string => {
      let s = ''
      for (let i = 0; i < n && at + i < dv.byteLength; i++) {
        const c = dv.getUint8(at + i)
        if (c === 0) break
        s += String.fromCharCode(c)
      }
      return s.trim()
    }
    const number = (type: number, at: number): number | undefined => {
      if (at + 4 > dv.byteLength) return undefined
      return type === 3 ? dv.getUint16(at, le) : type === 4 ? dv.getUint32(at, le) : undefined
    }

    let make = ''
    let model = ''
    let exifOffset = 0
    readIfd(dv.getUint32(4, le), (tag, type, n, at) => {
      if (tag === 271 && type === 2) make = text(at, n)
      else if (tag === 272 && type === 2) model = text(at, n)
      else if (tag === 34665) exifOffset = number(type, at) ?? 0
    })
    if (exifOffset) {
      readIfd(exifOffset, (tag, type, _n, at) => {
        // 34855 = ISO; 34867 = ISO bij nieuwere camera's
        if (tag === 34855 || (tag === 34867 && !info.iso)) {
          const v = number(type, at)
          if (v && v > 0 && v < 10_000_000) info.iso = v
        }
      })
    }
    const camera = cameraName(make, model)
    if (camera) info.camera = camera
  } catch {
    // Beschadigde gegevens: geen probleem, dan weten we de camera gewoon niet.
  }
  return info
}

/** Zoek het EXIF-blok in een JPEG en lees camera en ISO. */
export function readJpegExif(bytes: Uint8Array): ExifInfo {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return {}
  let o = 2
  while (o + 4 <= bytes.length && bytes[o] === 0xff) {
    const marker = bytes[o + 1]
    if (marker === 0xda || marker === 0xd9) break
    const len = (bytes[o + 2] << 8) | bytes[o + 3]
    if (len < 2) break
    if (marker === 0xe1 && bytes[o + 4] === 0x45 && bytes[o + 5] === 0x78 && bytes[o + 6] === 0x69 && bytes[o + 7] === 0x66) {
      return readTiffExif(bytes.subarray(o + 10, Math.min(bytes.length, o + 2 + len)))
    }
    o += 2 + len
  }
  return {}
}

/** Merk en type netjes samenvoegen, zonder het merk dubbel te noemen. */
export function cameraName(make: string, model: string): string {
  const mk = make.trim()
  const md = model.trim()
  if (!md) return mk
  if (!mk || md.toLowerCase().startsWith(mk.split(' ')[0].toLowerCase())) return md
  return `${mk} ${md}`
}
