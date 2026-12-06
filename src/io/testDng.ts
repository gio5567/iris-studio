// Testhulp: bouwt een minimaal, ongecomprimeerd DNG-bestand (Bayer RGGB, 16 bit) om het RAW-pad mee te proberen.
// Er is geen echt CR2-bestand beschikbaar; dit is het dichtste wat we zonder kunnen komen.
export function makeDng(w: number, h: number, value: (x: number, y: number) => number, iso = 400): Uint8Array {
  type E = { tag: number; type: number; count: number; data: number[] | string }
  const enc = new TextEncoder()
  const sizeOf = (t: number) => (t === 1 || t === 2 ? 1 : t === 3 ? 2 : t === 4 ? 4 : 8)
  const build = (entries: E[], base: number) => {
    entries.sort((a, b) => a.tag - b.tag)
    const ifdSize = 2 + entries.length * 12 + 4
    let extra = 0
    for (const e of entries) { const n = sizeOf(e.type) * e.count; if (n > 4) extra += n + (n & 1) }
    const buf = new Uint8Array(ifdSize + extra)
    const dv = new DataView(buf.buffer)
    dv.setUint16(0, entries.length, true)
    let xo = ifdSize
    entries.forEach((e, i) => {
      const o = 2 + i * 12
      dv.setUint16(o, e.tag, true); dv.setUint16(o + 2, e.type, true); dv.setUint32(o + 4, e.count, true)
      const n = sizeOf(e.type) * e.count
      const at = n > 4 ? xo : o + 8
      if (n > 4) { dv.setUint32(o + 8, base + xo, true); xo += n + (n & 1) }
      if (typeof e.data === 'string') buf.set(enc.encode(e.data), at)
      else e.data.forEach((v, k) => {
        if (e.type === 1) dv.setUint8(at + k, v)
        else if (e.type === 3) dv.setUint16(at + k * 2, v, true)
        else if (e.type === 4) dv.setUint32(at + k * 4, v, true)
        else if (e.type === 5) dv.setUint32(at + k * 4, v, true)
        else if (e.type === 10) dv.setInt32(at + k * 4, v, true)
      })
    })
    return buf
  }
  const pix = new Uint8Array(w * h * 2)
  const pdv = new DataView(pix.buffer)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pdv.setUint16((y * w + x) * 2, value(x, y), true)
  const pixOff = 8
  const exifOff = pixOff + pix.length
  const exif = build([{ tag: 34855, type: 3, count: 1, data: [iso] }], exifOff)
  const ifdOff = exifOff + exif.length
  const str = (s: string) => s + '\0'
  const make = str('Canon'), model = str('Canon EOS 450D')
  const ifd = build([
    { tag: 254, type: 4, count: 1, data: [0] },
    { tag: 256, type: 4, count: 1, data: [w] },
    { tag: 257, type: 4, count: 1, data: [h] },
    { tag: 258, type: 3, count: 1, data: [16] },
    { tag: 259, type: 3, count: 1, data: [1] },
    { tag: 262, type: 3, count: 1, data: [32803] },
    { tag: 271, type: 2, count: make.length, data: make },
    { tag: 272, type: 2, count: model.length, data: model },
    { tag: 273, type: 4, count: 1, data: [pixOff] },
    { tag: 274, type: 3, count: 1, data: [1] },
    { tag: 277, type: 3, count: 1, data: [1] },
    { tag: 278, type: 4, count: 1, data: [h] },
    { tag: 279, type: 4, count: 1, data: [pix.length] },
    { tag: 284, type: 3, count: 1, data: [1] },
    { tag: 33421, type: 3, count: 2, data: [2, 2] },
    { tag: 33422, type: 1, count: 4, data: [0, 1, 1, 2] },
    { tag: 34665, type: 4, count: 1, data: [exifOff] },
    { tag: 50706, type: 1, count: 4, data: [1, 4, 0, 0] },
    { tag: 50708, type: 2, count: model.length, data: model },
    { tag: 50714, type: 3, count: 1, data: [0] },
    { tag: 50717, type: 4, count: 1, data: [65535] },
    { tag: 50721, type: 10, count: 9, data: [3240479, 1000000, -1537150, 1000000, -498535, 1000000, -969256, 1000000, 1875992, 1000000, 41556, 1000000, 55648, 1000000, -204043, 1000000, 1057311, 1000000] },
    { tag: 50728, type: 5, count: 3, data: [1, 1, 1, 1, 1, 1] },
    { tag: 50778, type: 3, count: 1, data: [21] },
  ], ifdOff)
  const out = new Uint8Array(ifdOff + ifd.length)
  const dv = new DataView(out.buffer)
  out[0] = 0x49; out[1] = 0x49; dv.setUint16(2, 42, true); dv.setUint32(4, ifdOff, true)
  out.set(pix, pixOff); out.set(exif, exifOff); out.set(ifd, ifdOff)
  return out
}
