// Brengt een nieuwe versie uit, zodat de knop "Bijwerken" in het programma hem
// vindt. Gebruik:
//
//   bun run --bun uitgeven 1.0.1 "Wat er nieuw is, in gewone woorden"
//
// Dit zet het versienummer in package.json, bouwt het installatiebestand, zet
// de wijzigingen op GitHub en maakt daar een uitgave met het installatiebestand.
// Nodig: git en de GitHub-tool (gh), aangemeld met `gh auth login`.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const [version, notes] = process.argv.slice(2)
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Geef een versienummer mee, bijvoorbeeld: bun run --bun uitgeven 1.0.1 "Wat er nieuw is"')
  process.exit(1)
}

const run = (cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })
  if (r.exitCode !== 0) throw new Error(`Mislukt: ${cmd.join(' ')}`)
}
const out = (cmd: string[]) => Bun.spawnSync(cmd, { cwd: root }).stdout.toString().trim()

const tag = 'v' + version
if (out(['git', 'tag', '--list', tag])) throw new Error(`Versie ${version} bestaat al. Kies een hoger nummer.`)

// 1. Versienummer vastleggen.
const pkgPath = join(root, 'package.json')
const pkgText = readFileSync(pkgPath, 'utf8')
const current = (JSON.parse(pkgText) as { version: string }).version
writeFileSync(pkgPath, pkgText.replace(`"version": "${current}"`, `"version": "${version}"`))

// 2. Testen en bouwen. Gaat er iets mis, dan komt er geen uitgave.
run([process.execPath, 'x', '--bun', 'vitest', 'run'])
run([process.execPath, 'run', '--bun', 'release'])
const installer = join(root, 'release', 'Iris Studio installeren.exe')
if (!existsSync(installer)) throw new Error('Het installatiebestand is niet gemaakt.')

// 3. Alles naar GitHub en daar de uitgave maken.
run(['git', 'add', '-A'])
if (out(['git', 'status', '--porcelain'])) run(['git', 'commit', '-m', `Versie ${version}`])
run(['git', 'tag', tag])
run(['git', 'push', 'origin', 'HEAD', tag])
run(['gh', 'release', 'create', tag, installer, '--title', `Iris Studio ${version}`, '--notes', notes || `Versie ${version}`])

console.log(`Klaar: versie ${version} staat op GitHub. In het programma: knop "Bijwerken".`)
