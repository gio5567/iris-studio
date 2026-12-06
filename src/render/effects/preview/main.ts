// Testpagina voor de effecten: /src/render/effects/preview/index.html
// Opties in de adresbalk:
//   only=rays        alleen dit effect
//   px=420           grootte van elk plaatje in pixels (css = px)
//   css=420          weergavegrootte (om een grote render verkleind te tonen)
//   iris=0           gekozen kleur in plaats van iriskleuren
//   front=1          effect voor de iris
//   seed=5 size=3 strength=0.8 view=3 palette=green|brown|blueAmber
//   p.<sleutel>=waarde   een eigen regelaar van het effect
import type { EffectKind } from '../../../core/types'
import { EFFECT_LIST } from '../index'
import { EffectPreview, type PreviewOptions } from './gl'

const q = new URLSearchParams(location.search)
const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined)
const px = num('px') ?? 420
const css = num('css') ?? px
const only = q.get('only') as EffectKind | null
const params: Record<string, number> = {}
for (const [k, v] of q) if (k.startsWith('p.')) params[k.slice(2)] = Number(v)

const opts: PreviewOptions = {
  strength: num('strength'),
  size: num('size'),
  seed: num('seed'),
  view: num('view'),
  color: q.get('color') ? `#${q.get('color')}` : undefined,
  useIrisColors: q.has('iris') ? q.get('iris') !== '0' : undefined,
  layer: q.get('front') === '1' ? 'front' : q.has('front') ? 'behind' : undefined,
  showIris: q.get('showIris') !== '0',
  palette: (q.get('palette') as PreviewOptions['palette']) ?? undefined,
  params,
}

const grid = document.getElementById('grid')!
const status = document.getElementById('status')!
const lines: string[] = []
const report: Record<string, { ok: boolean; log: string; ms: number }> = {}

for (const def of EFFECT_LIST) {
  if (only && def.kind !== only) continue
  const fig = document.createElement('figure')
  const canvas = document.createElement('canvas')
  canvas.width = px
  canvas.height = px
  canvas.style.width = `${css}px`
  canvas.style.height = `${css}px`
  const cap = document.createElement('figcaption')
  fig.append(canvas, cap)
  grid.append(fig)
  try {
    const preview = new EffectPreview(canvas)
    const res = preview.draw(def, opts)
    const t0 = performance.now()
    if (res.ok) {
      for (let i = 0; i < 5; i++) preview.draw(def, opts)
      preview.gl.readPixels(0, 0, 1, 1, preview.gl.RGBA, preview.gl.UNSIGNED_BYTE, new Uint8Array(4))
    }
    const ms = (performance.now() - t0) / 5
    report[def.kind] = { ok: res.ok, log: res.log, ms }
    cap.textContent = `${def.label} (${def.kind}): ${res.ok ? 'OK' : 'FOUT'}  ${ms.toFixed(1)} ms`
    if (!res.ok) cap.className = 'bad'
    lines.push(`${def.kind}: ${res.ok ? 'compiled' : 'FAILED'} ${ms.toFixed(1)}ms${res.log ? `\n${res.log}` : ''}`)
  } catch (e) {
    report[def.kind] = { ok: false, log: String(e), ms: 0 }
    lines.push(`${def.kind}: EXCEPTION ${String(e)}`)
  }
}
status.textContent = lines.join('\n')
;(window as unknown as { __fxReport: unknown }).__fxReport = report
