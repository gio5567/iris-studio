// Het startprogramma van Iris Studio: serveert de ingebouwde app op deze
// computer (alleen bereikbaar vanaf deze computer zelf) en opent hem in een
// eigen venster. Sluit de gebruiker dat venster, dan stopt het programma.
//
// Het programma kijkt niet naar het browserproces om te weten of het venster
// nog open is: Edge geeft het venster vaak door aan een proces dat al draait
// en stopt dan zelf meteen. In plaats daarvan houdt de pagina een lijntje open
// met dit programma (/__leeft). Zolang er een lijntje is, blijft het draaien.

import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FILES } from './embedded'

// IRIS_PORT is alleen voor testen; normaal altijd dezelfde poort.
const PORT = Number(process.env.IRIS_PORT) || 47615
const URL_BASE = `http://127.0.0.1:${PORT}/`
/** Zo lang mag er geen venster zijn voordat het programma stopt (ook bij verversen). */
const GRACE_MS = 4000
/** Zo lang wachten we na het starten op het eerste venster. */
const FIRST_WINDOW_MS = 120000
/** Gaat het eigen venster niet open, dan na deze tijd de gewone browser proberen. */
const FALLBACK_MS = 10000

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
  svg: 'image/svg+xml',
  png: 'image/png',
  json: 'application/json',
}

// Dit stukje draait in de pagina en houdt het lijntje open.
const ALIVE_JS = `(function(){function c(){try{var w=new WebSocket('ws://'+location.host+'/__leeft');w.onclose=function(){setTimeout(c,1000)}}catch(_){setTimeout(c,1000)}}c()})();`

let windows = 0
let everConnected = false
let stopTimer: ReturnType<typeof setTimeout> | null = null

function scheduleStop(ms: number) {
  if (stopTimer) clearTimeout(stopTimer)
  stopTimer = setTimeout(() => {
    if (windows <= 0) process.exit(0)
  }, ms)
}

function startServer(): boolean {
  try {
    Bun.serve({
      hostname: '127.0.0.1',
      port: PORT,
      async fetch(req, server) {
        let path = decodeURIComponent(new URL(req.url).pathname)
        if (path === '/__leeft') return server.upgrade(req) ? undefined : new Response('Niet gevonden', { status: 404 })
        if (path === '/__leeft.js') return new Response(ALIVE_JS, { headers: { 'Content-Type': MIME.js, 'Cache-Control': 'no-store' } })
        if (path === '/' || !(path in FILES)) path = path.includes('.') ? path : '/index.html'
        const file = FILES[path]
        if (!file) return new Response('Niet gevonden', { status: 404 })
        const ext = path.slice(path.lastIndexOf('.') + 1)
        if (path === '/index.html') {
          const html = (await Bun.file(file).text()).replace('</head>', '<script src="/__leeft.js"></script></head>')
          return new Response(html, { headers: { 'Content-Type': MIME.html, 'Cache-Control': 'no-cache' } })
        }
        return new Response(Bun.file(file), {
          headers: {
            'Content-Type': MIME[ext] ?? 'application/octet-stream',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        })
      },
      websocket: {
        open() {
          windows++
          everConnected = true
          if (stopTimer) {
            clearTimeout(stopTimer)
            stopTimer = null
          }
        },
        close() {
          windows--
          if (windows <= 0) scheduleStop(GRACE_MS)
        },
        message() {},
      },
    })
    return true
  } catch {
    // De poort is bezet: Iris Studio draait al. Open dan alleen het venster.
    return false
  }
}

function findBrowser(): string | null {
  // Ook de vaste plekken proberen, voor het geval een omgevingsvariabele ontbreekt.
  const drive = process.env.SystemDrive ?? 'C:'
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA, drive + '/Program Files (x86)', drive + '/Program Files'].filter(Boolean) as string[]
  // Schuine strepen naar voren: werkt op Windows net zo goed en kan niet stuk
  // gaan door een weggevallen backslash.
  const candidates = ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']
  for (const rel of candidates) {
    for (const root of roots) {
      const p = join(root, rel)
      if (existsSync(p)) return p
    }
  }
  return null
}

function openDefaultBrowser() {
  try {
    Bun.spawn(["cmd", "/c", "start", "", URL_BASE], { stdio: ["ignore", "ignore", "ignore"] })
  } catch {
    // Niets meer te proberen.
  }
}

function openWindow() {
  const browser = findBrowser()
  if (!browser) return openDefaultBrowser()
  try {
    // Een eigen profielmap houdt Iris Studio los van het gewone internetten.
    const profile = join(process.env.LOCALAPPDATA ?? process.env.TEMP ?? ".", "IrisStudio", "venster")
    mkdirSync(profile, { recursive: true })
    Bun.spawn([browser, `--app=${URL_BASE}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--start-maximized"], {
      stdio: ["ignore", "ignore", "ignore"],
    })
  } catch {
    return openDefaultBrowser()
  }
  // Vangnet: meldt zich na een tijdje geen venster, open dan de gewone browser.
  setTimeout(() => {
    if (!everConnected) openDefaultBrowser()
  }, FALLBACK_MS)
}

function main() {
  const serving = startServer()
  if (process.env.IRIS_NO_BROWSER === '1') return // alleen voor testen: laat de server draaien
  openWindow()
  // Draait Iris Studio al, dan heeft dat programma het venster nu geopend.
  if (!serving) setTimeout(() => process.exit(0), 500)
  else scheduleStop(FIRST_WINDOW_MS)
}

main()
