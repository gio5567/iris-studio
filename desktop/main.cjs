// Iris Studio als gewoon programma op de pc: een eigen venster met de app erin.
// Er is geen browser en geen internet nodig; alles zit in het programma zelf.

const { app, BrowserWindow, Menu, dialog, protocol, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { setupUpdates } = require('./update.cjs')

const APP_DIR = path.join(__dirname, 'dist')
const ORIGIN = 'iris://app'

const MIME = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  json: 'application/json',
}

// Een eigen adres voor de app, zodat instellingen bewaard blijven en de app
// zich gedraagt zoals op een gewone website (workers, wasm, opslaan).
protocol.registerSchemesAsPrivileged([{ scheme: 'iris', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }])

// Nederlandse vensters voor openen en opslaan.
app.commandLine.appendSwitch('lang', 'nl')

/** @type {BrowserWindow | null} */
let win = null
// Tijdens bijwerken sluit het programma zonder nog iets te vragen.
let updating = false

function serve(request) {
  let rel = decodeURIComponent(new URL(request.url).pathname)
  if (rel === '/' || !path.extname(rel)) rel = '/index.html'
  const file = path.normalize(path.join(APP_DIR, rel))
  if (!file.startsWith(APP_DIR)) return new Response('Niet toegestaan', { status: 403 })
  try {
    const data = fs.readFileSync(file)
    const ext = path.extname(file).slice(1).toLowerCase()
    return new Response(data, { headers: { 'Content-Type': MIME[ext] || 'application/octet-stream' } })
  } catch {
    return new Response('Niet gevonden', { status: 404 })
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    show: false,
    title: 'Iris Studio',
    backgroundColor: '#14161a',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, preload: path.join(__dirname, 'preload.cjs') },
  })
  win.maximize()
  win.once('ready-to-show', () => win && win.show())
  win.on('closed', () => {
    win = null
  })

  // De app blijft in zijn eigen venster; links naar buiten openen niets.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN)) e.preventDefault()
  })

  // Vraagt de app om bevestiging bij het sluiten, toon dan een duidelijke vraag.
  win.webContents.on('will-prevent-unload', (e) => {
    if (updating) {
      e.preventDefault()
      return
    }
    const keuze = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Terug naar Iris Studio', 'Toch afsluiten'],
      defaultId: 0,
      cancelId: 0,
      title: 'Iris Studio afsluiten',
      message: 'Wilt u Iris Studio afsluiten?',
      detail: 'Werk dat u nog niet hebt opgeslagen gaat verloren.',
    })
    if (keuze === 1) e.preventDefault()
  })

  // Het opslaan-venster van de browser werkt hier niet; zonder deze functie kiest
  // de app zelf de gewone weg, en die komt uit bij setupSaving().
  win.webContents.on('dom-ready', () => {
    void win.webContents.executeJavaScript('window.showSaveFilePicker = undefined; 0')
  })

  void win.loadURL(ORIGIN + '/')
}

const FILTERS = {
  png: { name: 'PNG-afbeelding', extensions: ['png'] },
  jpg: { name: 'JPEG-afbeelding', extensions: ['jpg', 'jpeg'] },
  tif: { name: 'TIFF-afbeelding', extensions: ['tif', 'tiff'] },
  irisproject: { name: 'Iris Studio-project', extensions: ['irisproject'] },
}
let lastSaveDir = null

/** Opslaan gaat via het gewone "Opslaan als"-venster van Windows. */
function setupSaving() {
  session.defaultSession.on('will-download', (event, item) => {
    const name = item.getFilename()
    const ext = path.extname(name).slice(1).toLowerCase()
    const dir = lastSaveDir || app.getPath('pictures')
    const options = { title: 'Opslaan als', buttonLabel: 'Opslaan', defaultPath: path.join(dir, name), filters: FILTERS[ext] ? [FILTERS[ext]] : [] }
    const target = win ? dialog.showSaveDialogSync(win, options) : dialog.showSaveDialogSync(options)
    if (!target) {
      event.preventDefault()
      return
    }
    lastSaveDir = path.dirname(target)
    item.setSavePath(target)
    item.once('done', (_e, state) => {
      if (state !== 'completed' && state !== 'cancelled' && win) {
        dialog.showMessageBox(win, { type: 'error', title: 'Opslaan is niet gelukt', message: 'Het bestand kon niet worden opgeslagen.', detail: 'Kies een andere map of een andere naam en probeer het opnieuw.' })
      }
    })
  })
}

// Start de gebruiker het programma nog een keer, toon dan het venster dat er al is.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    protocol.handle('iris', serve)
    setupSaving()
    setupUpdates(
      () => win,
      () => {
        updating = true
      },
    )
    createWindow()
  })
  app.on('window-all-closed', () => app.quit())
}
