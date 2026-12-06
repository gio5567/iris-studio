// Bouwt "Iris Studio.exe": de hele app plus een klein startprogramma in een
// bestand. Gebruik: bun run --bun release
import { readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { writePng, concatParts } from '../src/io/png'

const root = join(import.meta.dir, '..')
const dist = join(root, 'dist')
const run = (cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })
  if (r.exitCode !== 0) throw new Error(`Mislukt: ${cmd.join(' ')}`)
}

// 1. De app bouwen.
run([process.execPath, 'run', '--bun', 'build'])

// 2. Lijst van alle bestanden van de app, zodat ze in de exe worden ingebouwd.
const files: string[] = []
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else files.push(p)
  }
}
walk(dist)
const lines = files.map((f, i) => `import f${i} from ${JSON.stringify('../dist/' + relative(dist, f).replace(/\\/g, '/'))} with { type: 'file' }`)
const map = files.map((f, i) => `  ${JSON.stringify('/' + relative(dist, f).replace(/\\/g, '/'))}: f${i},`)
writeFileSync(join(root, 'launcher', 'embedded.ts'), `// Automatisch gemaakt door scripts/build-exe.ts. Niet met de hand wijzigen.\n${lines.join('\n')}\n\nexport const FILES: Record<string, string> = {\n${map.join('\n')}\n}\n`)

// 3. Pictogram: een getekende iris, als .ico met een PNG van 256 px erin.
const N = 256
const png = concatParts(
  writePng({
    width: N,
    height: N,
    channels: 4,
    depth: 8,
    srgb: true,
    writeRow(y, out, off) {
      for (let x = 0; x < N; x++) {
        const dx = (x + 0.5 - N / 2) / (N / 2)
        const dy = (y + 0.5 - N / 2) / (N / 2)
        const d = Math.hypot(dx, dy)
        const ang = Math.atan2(dy, dx)
        const fibre = 0.5 + 0.5 * Math.sin(ang * 36 + Math.sin(ang * 7) * 2)
        const edge = Math.min(1, Math.max(0, (0.96 - d) / 0.03))
        const pupil = Math.min(1, Math.max(0, (0.36 - d) / 0.03))
        const rim = Math.min(1, Math.max(0, (d - 0.8) / 0.16))
        const inner = Math.min(1, Math.max(0, (0.56 - d) / 0.2))
        let r = 40 + fibre * 70 + inner * 150
        let g = 110 + fibre * 90 + inner * 60
        let b = 190 + fibre * 60 - inner * 110
        const dark = (1 - rim * 0.7) * (1 - pupil)
        r *= dark
        g *= dark
        b *= dark
        const o = off + x * 4
        out[o] = r
        out[o + 1] = g
        out[o + 2] = b
        out[o + 3] = edge * 255
      }
    },
  }),
)
const ico = new Uint8Array(22 + png.length)
const dv = new DataView(ico.buffer)
dv.setUint16(2, 1, true) // type: pictogram
dv.setUint16(4, 1, true) // een afbeelding
dv.setUint16(10, 1, true) // kleurvlakken
dv.setUint16(12, 32, true) // bits per pixel
dv.setUint32(14, png.length, true)
dv.setUint32(18, 22, true)
ico.set(png, 22)
const outDir = join(root, 'release')
mkdirSync(outDir, { recursive: true })
const icoPath = join(root, 'launcher', 'iris.ico')
writeFileSync(icoPath, ico)

// 4. De exe bouwen.
run([
  process.execPath,
  'build',
  join(root, 'launcher', 'main.ts'),
  '--compile',
  '--windows-hide-console',
  `--windows-icon=${icoPath}`,
  '--windows-title=Iris Studio',
  '--windows-description=Iris Studio',
  `--outfile=${join(outDir, 'Iris Studio.exe')}`,
])
console.log('Klaar: release/Iris Studio.exe')
