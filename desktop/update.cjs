// Bijwerken via de knop in het programma. Er wordt alleen contact gezocht met
// GitHub als de gebruiker op de knop drukt; foto's gaan nooit mee.

const { app, ipcMain, net } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

// Waar de uitgaven staan. IRIS_UPDATE_URL is er alleen om te testen.
const REPO = require('./package.json').irisRepo
const LATEST_URL = process.env.IRIS_UPDATE_URL || `https://api.github.com/repos/${REPO}/releases/latest`

/** "v1.2.3" of "1.2.3" naar [1, 2, 3]. */
function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text).trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function isNewer(latest, current) {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** De laatste uitgave met het installatiebestand erin, of null. */
async function fetchLatest() {
  const res = await net.fetch(LATEST_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'IrisStudio' }, cache: 'no-store' })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const release = await res.json()
  const asset = (release.assets || []).find((a) => /\.exe$/i.test(a.name))
  if (!asset || !parseVersion(release.tag_name)) return null
  return { version: parseVersion(release.tag_name).join('.'), notes: String(release.body || '').trim(), url: asset.browser_download_url, size: asset.size }
}

/** @type {Awaited<ReturnType<typeof fetchLatest>>} */
let found = null
let busy = false

async function check() {
  const current = app.getVersion()
  try {
    const latest = await fetchLatest()
    if (!latest || !isNewer(latest.version, current)) return { status: 'actueel', current }
    found = latest
    return { status: 'beschikbaar', current, latest: latest.version, notes: latest.notes }
  } catch {
    return { status: 'mislukt', current }
  }
}

async function download(url, target, expectedSize, onProgress) {
  const res = await net.fetch(url, { headers: { 'User-Agent': 'IrisStudio' } })
  if (!res.ok || !res.body) throw new Error('HTTP ' + res.status)
  const total = Number(res.headers.get('content-length')) || expectedSize || 0
  const out = fs.createWriteStream(target)
  let received = 0
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      if (!out.write(value)) await new Promise((r) => out.once('drain', r))
      if (total) onProgress(Math.min(1, received / total))
    }
  } finally {
    await new Promise((r) => out.end(r))
  }
  if (expectedSize && received !== expectedSize) throw new Error('onvolledig')
}

/** Kort logboek, om achteraf te kunnen zien waarom bijwerken niet lukte. */
function log(text) {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'bijwerken.log'), new Date().toISOString() + ' ' + text + '\n')
  } catch {}
}

/**
 * Start het installatiebestand los van dit programma. Windows (virusscanner)
 * houdt een vers opgehaald bestand soms even vast: dan een paar keer proberen.
 */
async function startInstaller(target) {
  const args = ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS', '/UPDATE=1', '/LOG=' + path.join(app.getPath('userData'), 'installatie.log')]
  let last = null
  for (let poging = 1; poging <= 8; poging++) {
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(target, args, { detached: true, stdio: 'ignore' })
        child.once('error', reject)
        child.once('spawn', () => {
          child.unref()
          resolve()
        })
      })
      log('installatie gestart (poging ' + poging + ')')
      return
    } catch (err) {
      last = err
      log('starten mislukt (poging ' + poging + '): ' + (err && err.message))
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  throw last
}

/**
 * @param {() => import('electron').BrowserWindow | null} getWindow
 * @param {() => void} beforeQuit  wordt aangeroepen vlak voor het afsluiten
 */
function setupUpdates(getWindow, beforeQuit) {
  ipcMain.on('iris:version', (e) => {
    e.returnValue = app.getVersion()
  })
  ipcMain.handle('iris:update-check', check)
  ipcMain.handle('iris:update-install', async () => {
    if (busy) return false
    busy = true
    try {
      if (!found) await check()
      if (!found) return false
      const target = path.join(app.getPath('temp'), `Iris Studio ${found.version} installeren.exe`)
      await download(found.url, target, found.size, (fraction) => {
        const win = getWindow()
        if (win) win.webContents.send('iris:update-progress', fraction)
      })
      // De installatie sluit dit programma, zet de nieuwe versie neer en start
      // het daarna opnieuw (zie /UPDATE=1 in installer/iris-studio.iss).
      await startInstaller(target)
      setTimeout(() => {
        beforeQuit()
        app.quit()
      }, 1500)
      return true
    } catch (err) {
      log('bijwerken mislukt: ' + (err && err.message))
      return false
    } finally {
      busy = false
    }
  })
}

module.exports = { setupUpdates, isNewer, parseVersion }
