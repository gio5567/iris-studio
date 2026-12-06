// Bouwt Iris Studio als gewoon Windows-programma (eigen venster, geen browser
// nodig) en maakt er een installatiebestand van. Gebruik: bun run --bun release
//
// Resultaat:
//   release/Iris Studio/        de programmamap, met "Iris Studio.exe" erin
//   release/Iris Studio installeren.exe   het installatiebestand, om door te geven

import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packager } from '@electron/packager'

const root = join(import.meta.dir, '..')
const release = join(root, 'release')
const stage = join(root, 'build', 'desktop-app')
const run = (cmd: string[], cwd = root) => {
  const r = Bun.spawnSync(cmd, { cwd, stdio: ['ignore', 'inherit', 'inherit'] })
  if (r.exitCode !== 0) throw new Error(`Mislukt: ${cmd.join(' ')}`)
}

// 1. De app bouwen.
run([process.execPath, 'run', '--bun', 'build'])

// 2. Pictogram (gemaakt door scripts/build-exe.ts, hier als vast bestand).
const icon = join(root, 'desktop', 'iris.ico')

// 3. Klaarzetten wat in het programma komt: de app en het startbestand.
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
cpSync(join(root, 'dist'), join(stage, 'dist'), { recursive: true })
for (const f of ['main.cjs', 'preload.cjs', 'update.cjs']) cpSync(join(root, 'desktop', f), join(stage, f))
const pkg = (await Bun.file(join(root, 'package.json')).json()) as { version: string; irisRepo: string }
const electronVersion = (await Bun.file(join(root, 'node_modules', 'electron', 'package.json')).json()).version as string
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'iris-studio', productName: 'Iris Studio', version: pkg.version, irisRepo: pkg.irisRepo, main: 'main.cjs' }, null, 2))

// 4. Inpakken tot een programmamap.
const outTmp = join(root, 'build', 'desktop-out')
rmSync(outTmp, { recursive: true, force: true })
const [built] = await packager({
  dir: stage,
  out: outTmp,
  name: 'Iris Studio',
  executableName: 'Iris Studio',
  platform: 'win32',
  arch: 'x64',
  electronVersion,
  icon,
  asar: true,
  prune: false,
  overwrite: true,
  appVersion: pkg.version,
  win32metadata: { CompanyName: 'Iris Studio', FileDescription: 'Iris Studio', ProductName: 'Iris Studio' },
})
if (!built) throw new Error('Inpakken is mislukt')

const appDir = join(release, 'Iris Studio')
rmSync(appDir, { recursive: true, force: true })
mkdirSync(release, { recursive: true })
// Windows (virusscanner) houdt de verse map soms even vast: een paar keer proberen.
for (let poging = 1; ; poging++) {
  try {
    renameSync(built, appDir)
    break
  } catch (err) {
    if (poging >= 10) {
      // Verplaatsen blijft geweigerd: dan kopieren, dat mag wel.
      cpSync(built, appDir, { recursive: true })
      break
    }
    await Bun.sleep(1500)
  }
}
cpSync(join(root, 'desktop', 'Lees mij.txt'), join(appDir, 'Lees mij.txt'))

// 5. Het installatiebestand om door te geven.
rmSync(join(release, 'Iris Studio.zip'), { force: true })
const iscc = join(root, 'node_modules', 'innosetup', 'bin', 'ISCC.exe')
run([iscc, '/Q', '/DAppVersion=' + pkg.version, join(root, 'installer', 'iris-studio.iss')])

console.log('Klaar: release/Iris Studio installeren.exe (programmamap: release/Iris Studio/)')
