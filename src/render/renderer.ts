// De WebGL2-weergave van Iris Studio: foto ontwikkelen, uitsnede tonen,
// compositie tekenen en exporteren. Contract: ./types.ts.
//
// Opbouw:
// - "Pipe": de foto van de actieve iris op volle resolutie op de videokaart,
//   in stappen (foto + herstel -> ontruisen -> ontwikkelen) die elk hun eigen
//   sleutel hebben, zodat alleen opnieuw wordt gerekend wat veranderd is.
// - "Dev": de ontwikkelde iris (vierkant, rechtgezet, met uitsnede) die de
//   compositie gebruikt, plus de kleurenring voor de effecten.
// - De compositie wordt laag voor laag opgebouwd in lineair licht. Het
//   voorbeeld op het scherm en de export in tegels gebruiken dezelfde code.

import { assets } from '../core/assets'
import { COMP_SHORT_SIDE, clamp, compSceneSize, ellipseRadius, hexToRgb, placementInScene } from '../core/geometry'
import { DEVELOPED_MARGIN } from '../core/types'
import type { BlendMode, BrushStroke, Composition, EffectLayer, Id, IrisItem, Placement, Project, Raster, TextLayer } from '../core/types'
import {
  EVEN_TEX, backgroundImageRect, contrastPower, evenLightField, finishRing, hexToLinear, irisRegion, irisSampleSource,
  nativeDevelopedSize, packStops, rasterizeEvenField, ringLightColors, sampleIris, whiteBalanceGains,
} from './develop'
import { getEffect } from './effects'
import { EFFECT_COMMON_GLSL } from './effects/common'
import { EFFECT_UNIFORMS_GLSL } from './effects/types'
import { buildProgram, createTex, deleteTex, genMips, rectCovers, rectExpand, rectIntersect, type GL, type Program, type Rect, type Tex } from './glutil'
import { convertPixels } from './half'
import * as S from './shaders'
import type { CreateRenderer, DrawCompositionOptions, DrawPhotoOptions, RenderCompositionOptions, Renderer } from './types'

const STAGE_BG = hexToRgb('#0e0e0e')
const CUT_BG = hexToLinear('#060606')
const BLEND_INDEX: Record<BlendMode, number> = { normal: 0, screen: 1, add: 2, multiply: 3, overlay: 4, lighten: 5 }
const TILE = 1024
const PREVIEW_DEV_MAX = 2048
const MASK_MAX = 4096
/** Grootste vervaging van de achtergrond: sigma in scene-eenheden (korte zijde = 1000). */
const BG_BLUR_MAX = 40

interface MaskState {
  irisId: Id
  autoKey: string
  scale: number
  a: Tex
  b: Tex
  committed: BrushStroke[]
  rev: number
  finalStroke: BrushStroke | null
  finalRev: number
  finalCount: number
}

interface Pipe {
  photoId: Id
  photoVersion: number
  w: number
  h: number
  full: Rect
  base: Tex
  baseRev: number
  heals: string[]
  tenA: Tex | null
  tenB: Tex | null
  tenKey: string
  den: Tex | null
  denKey: string
  denRegion: Rect | null
  blur: Tex | null
  blurTmp: Tex | null
  blurKey: string
  blurRegion: Rect | null
  clarA: Tex | null
  clarB: Tex | null
  clarKey: string
  dev: Tex | null
  devKey: string
  devRegion: Rect | null
  /** Lichtverloop over de iris voor "Licht gelijkmaken" (klein, op de CPU berekend). */
  even: Tex | null
  evenRev: number
  evenDeps: unknown[]
  mask: MaskState | null
}

/** Een ontwikkelde iris op de videokaart. */
interface Dev {
  tex: Tex
  ring: Tex
  avg: [number, number, number]
  pupilRadius: number
}

interface DevEntry {
  dev: Dev
  geometry: unknown
  adjustments: unknown
  healPatches: unknown
  assetKey: string
}

interface TextEntry {
  tex: WebGLTexture
  /** In scene-eenheden. */
  rect: Rect
  used: number
}

interface CompCtx {
  comp: Composition
  cur: Tex
  tmp: Tex
  /** Het deel van het doel waarin getekend wordt (doelpixels). */
  frame: Rect
  origin: [number, number]
  pxToScene: [number, number]
  devs: Map<Id, Dev>
  texts: Map<string, TextEntry>
}

function isPrefix<T>(prefix: T[], list: T[]): boolean {
  if (prefix.length > list.length) return false
  for (let i = 0; i < prefix.length; i++) if (prefix[i] !== list[i]) return false
  return true
}

function abortError(): Error {
  return new DOMException('Het opslaan is afgebroken.', 'AbortError')
}

class GLRenderer {
  private canvas: HTMLCanvasElement
  private gl: GL
  private maxTex: number
  private programs = new Map<string, Program | null>()
  private disposed = false
  private rev = 0
  private frameNo = 0

  private pipe: Pipe | null = null
  private devCache = new Map<Id, DevEntry>()
  private black: Tex | null = null
  private ringTmp: Tex | null = null
  private strokeVao: WebGLVertexArrayObject | null = null
  private strokeBuf: WebGLBuffer | null = null

  private preview: { cur: Tex; tmp: Tex } | null = null
  private previewTexts = new Map<string, TextEntry>()
  private tiles: { cur: Tex; tmp: Tex; enc: Tex } | null = null
  private bgImg: { key: string; tex: Tex } | null = null
  private bgBlur: { key: string; tex: Tex } | null = null
  private fontRequests = new Set<string>()
  private lastDraw: (() => void) | null = null

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('WebGL2 is niet beschikbaar')
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('De videokaart kan niet in hoge kleurdiepte tekenen (EXT_color_buffer_float ontbreekt)')
    gl.getExtension('OES_texture_float_linear')
    this.gl = gl
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.resetState()
    canvas.addEventListener('webglcontextlost', this.onLost)
    canvas.addEventListener('webglcontextrestored', this.onRestored)
  }

  // -------------------------------------------------------------------------
  // Basis
  // -------------------------------------------------------------------------

  private onLost = (e: Event) => {
    e.preventDefault()
  }

  private onRestored = () => {
    // Alle GPU-objecten zijn weg: vergeet ze en teken opnieuw.
    this.forget()
    this.resetState()
    this.lastDraw?.()
  }

  private resetState() {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindVertexArray(null)
    gl.useProgram(null)
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.blendEquation(gl.FUNC_ADD)
    gl.colorMask(true, true, true, true)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }

  /** Alle verwijzingen naar GPU-objecten loslaten zonder ze te verwijderen. */
  private forget() {
    this.programs.clear()
    this.pipe = null
    this.devCache.clear()
    this.black = null
    this.ringTmp = null
    this.strokeVao = null
    this.strokeBuf = null
    this.preview = null
    this.previewTexts.clear()
    this.tiles = null
    this.bgImg = null
    this.bgBlur = null
  }

  private program(fs: string, label: string, vs = S.VS_FULL): Program | null {
    const key = vs === S.VS_FULL ? fs : vs + fs
    let p = this.programs.get(key)
    if (p === undefined) {
      p = buildProgram(this.gl, vs, fs, label)
      this.programs.set(key, p)
    }
    return p
  }

  private must(fs: string, label: string, vs = S.VS_FULL): Program {
    const p = this.program(fs, label, vs)
    if (!p) throw new Error(`Shader "${label}" kan niet worden gebouwd`)
    return p.use()
  }

  /** Kies het doel (null = het zichtbare canvas) en het gebied waarin getekend wordt. */
  private target(t: Tex | null, scissor?: Rect) {
    const gl = this.gl
    this.blackTex() // bestaat zeker voordat er uniforms gezet worden
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null)
    gl.viewport(0, 0, t ? t.w : this.canvas.width, t ? t.h : this.canvas.height)
    gl.disable(gl.BLEND)
    if (scissor) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(scissor.x, scissor.y, scissor.w, scissor.h)
    } else {
      gl.disable(gl.SCISSOR_TEST)
    }
  }

  private draw() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3)
  }

  /** Een zwarte texture van 1 x 1 (nieuwe textures zijn met nullen gevuld). */
  private blackTex(): Tex {
    if (!this.black) this.black = createTex(this.gl, 1, 1, this.gl.R8, { nearest: true, target: false })
    return this.black
  }

  /** Zet een Raster (16-bit sRGB) als lineaire half-floats in een RGBA16F-texture. */
  private uploadRaster(t: Tex, raster: Raster) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, t.tex)
    const w = raster.width
    const rows = Math.max(1, Math.floor(262144 / w))
    const buf = new Uint16Array(rows * w * 4)
    for (let y = 0; y < raster.height; y += rows) {
      const n = Math.min(rows, raster.height - y)
      convertPixels(raster.data, y * w, n * w, buf)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, n, gl.RGBA, gl.HALF_FLOAT, n === rows ? buf : buf.subarray(0, n * w * 4))
    }
  }

  // -------------------------------------------------------------------------
  // De foto op de videokaart
  // -------------------------------------------------------------------------

  private freePipe() {
    const p = this.pipe
    if (!p) return
    const gl = this.gl
    for (const t of [p.base, p.tenA, p.tenB, p.den, p.blur, p.blurTmp, p.clarA, p.clarB, p.dev, p.even, p.mask?.a, p.mask?.b]) deleteTex(gl, t)
    this.pipe = null
  }

  private ensurePipe(project: Project, iris: IrisItem): Pipe | null {
    void project
    const gl = this.gl
    const raster = assets.getRaster(iris.photoId)
    if (!raster) return null
    if (raster.width > this.maxTex || raster.height > this.maxTex) throw new Error('De foto is te groot voor deze videokaart')
    const ver = assets.version(iris.photoId)
    let p = this.pipe
    let dirty = false
    if (!p || p.photoId !== iris.photoId || p.photoVersion !== ver || p.w !== raster.width || p.h !== raster.height) {
      this.freePipe()
      const base = createTex(gl, raster.width, raster.height, gl.RGBA16F, { mips: true })
      this.uploadRaster(base, raster)
      p = this.pipe = {
        photoId: iris.photoId, photoVersion: ver, w: raster.width, h: raster.height,
        full: { x: 0, y: 0, w: raster.width, h: raster.height },
        base, baseRev: 0, heals: [],
        tenA: null, tenB: null, tenKey: '',
        den: null, denKey: '', denRegion: null,
        blur: null, blurTmp: null, blurKey: '', blurRegion: null,
        clarA: null, clarB: null, clarKey: '',
        dev: null, devKey: '', devRegion: null,
        even: null, evenRev: 0, evenDeps: [],
        mask: null,
      }
      dirty = true
    }
    // Herstelstukjes over de foto leggen.
    const heals: string[] = []
    const patches: { x: number; y: number; w: number; h: number; raster: Raster }[] = []
    for (const hp of iris.healPatches) {
      const r = assets.getRaster(hp.assetId)
      if (!r) continue
      heals.push(`${hp.assetId}:${assets.version(hp.assetId)}:${hp.x}:${hp.y}:${hp.width}:${hp.height}`)
      patches.push({ x: hp.x, y: hp.y, w: hp.width, h: hp.height, raster: r })
    }
    if (!isPrefix(p.heals, heals)) {
      this.uploadRaster(p.base, raster)
      p.heals = []
      dirty = true
    }
    for (let i = p.heals.length; i < heals.length; i++) {
      const pt = patches[i]
      if (pt.raster.width > this.maxTex || pt.raster.height > this.maxTex) continue
      const same = pt.raster.width === pt.w && pt.raster.height === pt.h
      const tmp = createTex(gl, pt.raster.width, pt.raster.height, gl.RGBA16F, { target: false, nearest: same })
      this.uploadRaster(tmp, pt.raster)
      const rect = rectIntersect({ x: Math.floor(pt.x), y: Math.floor(pt.y), w: Math.ceil(pt.w) + 1, h: Math.ceil(pt.h) + 1 }, p.full)
      if (rect.w > 0 && rect.h > 0) {
        this.target(p.base, rect)
        gl.enable(gl.BLEND)
        gl.blendEquation(gl.FUNC_ADD)
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE)
        this.must(S.FS_PATCH, 'herstel').tex('uSrc', 0, tmp.tex).f('uRect', pt.x, pt.y, pt.w, pt.h)
        this.draw()
        gl.disable(gl.BLEND)
      }
      deleteTex(gl, tmp)
      dirty = true
    }
    p.heals = heals
    if (dirty) {
      genMips(gl, p.base)
      p.baseRev = ++this.rev
    }
    return p
  }

  /**
   * Het lichtverloop over de iris als kleine texture (zie evenLightField).
   * Wordt alleen opnieuw berekend als de foto, de uitsnede of het masker verandert.
   */
  private ensureEven(p: Pipe, iris: IrisItem): Tex {
    const gl = this.gl
    const g = iris.geometry
    const maskVer = g.autoMaskId ? assets.version(g.autoMaskId) : 0
    const deps: unknown[] = [p.baseRev, g.iris, g.pupil, g.maskStrokes, g.autoMaskId, maskVer]
    if (!p.even) p.even = createTex(gl, EVEN_TEX, EVEN_TEX, gl.R16F, { target: false })
    if (p.evenRev === 0 || deps.length !== p.evenDeps.length || deps.some((d, i) => d !== p.evenDeps[i])) {
      const raster = assets.getRaster(iris.photoId)
      let data = new Float32Array(EVEN_TEX * EVEN_TEX)
      if (raster) {
        const samples = sampleIris(raster, g, irisSampleSource(iris))
        data = rasterizeEvenField(samples, evenLightField(samples)) as Float32Array<ArrayBuffer>
      }
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, p.even.tex)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, EVEN_TEX, EVEN_TEX, gl.RED, gl.FLOAT, data)
      p.evenDeps = deps
      p.evenRev = ++this.rev
    }
    return p.even
  }

  /** De foto met alle regelaars toegepast (zonder uitsnede), geldig binnen `region`. */
  private ensureDev(p: Pipe, iris: IrisItem, region: Rect): Tex {
    const gl = this.gl
    const a = iris.adjustments
    const irisRadius = ellipseRadius(iris.geometry.iris)
    // Projecten van voor deze regelaar hebben hem niet: dan staat hij uit.
    const evenAmount = Number.isFinite(a.evenLight) ? clamp(a.evenLight / 100, 0, 1) : 0
    const even = evenAmount > 0 ? this.ensureEven(p, iris) : null
    const ei = iris.geometry.iris
    let src = p.base
    let srcKey = `b${p.baseRev}`

    // 1. Ruis verminderen.
    if (a.denoise > 0) {
      const key = `${p.baseRev}|${a.denoise}`
      const need = rectExpand(region, 16, p.full)
      if (!p.den) p.den = createTex(gl, p.w, p.h, gl.RGBA16F, { nearest: true })
      if (p.denKey !== key || !rectCovers(p.denRegion, need)) {
        const s = a.denoise / 100
        // a. Richting van de vezels (halve resolutie, hangt alleen van de foto af).
        const hw = Math.max(4, p.w >> 1)
        const hh = Math.max(4, p.h >> 1)
        if (!p.tenA || !p.tenB) {
          p.tenA = createTex(gl, hw, hh, gl.RGBA16F)
          p.tenB = createTex(gl, hw, hh, gl.RGBA16F)
          p.tenKey = ''
        }
        if (p.tenKey !== `${p.baseRev}`) {
          this.target(p.tenA)
          this.must(S.FS_TENSOR, 'vezelrichting').tex('uSrc', 0, p.base.tex).f('uInvSize', 1 / hw, 1 / hh)
          this.draw()
          const gs = this.must(S.FS_GAUSS, 'vervagen').f('uInvSize', 1 / hw, 1 / hh).f('uSigma', 2.5)
          this.target(p.tenB)
          gs.tex('uSrc', 0, p.tenA.tex).f('uDir', 1, 0)
          this.draw()
          this.target(p.tenA)
          gs.tex('uSrc', 0, p.tenB.tex).f('uDir', 0, 1)
          this.draw()
          p.tenKey = `${p.baseRev}`
        }
        // b. De gids; tijdelijk in de texture van de ontwikkelde foto (die wordt hierna toch opnieuw gemaakt).
        if (!p.dev) p.dev = createTex(gl, p.w, p.h, gl.RGBA16F, { mips: true })
        p.devKey = ''
        p.devRegion = null
        const sigG = 0.03 + 0.1 * s
        this.target(p.dev, rectExpand(need, 4, p.full))
        this.must(S.FS_DENOISE_GUIDE, 'ruis-gids')
          .tex('uSrc', 0, p.base.tex)
          .tex('uTensor', 1, p.tenA.tex)
          .f('uInvSize', 1 / p.w, 1 / p.h)
          .f('uInvRange', 1 / (2 * sigG * sigG))
          .f('uCohLo', 0.25)
          .f('uCohHi', 0.6)
        this.draw()
        // c. Het filter zelf.
        const sigL = 0.003 + 0.018 * s
        const sigS = 1.6 + 2.4 * s
        const sigC = sigL * 3
        const sigCh = 0.04 + 0.12 * s
        this.target(p.den, need)
        this.must(S.FS_DENOISE, 'ruis')
          .tex('uSrc', 0, p.base.tex)
          .tex('uGuide', 1, p.dev.tex)
          .f('uInvRangeL', 1 / (2 * sigL * sigL))
          .f('uInvSpaceL', 1 / (2 * sigS * sigS))
          .f('uInvRangeC', 1 / (2 * sigC * sigC))
          .f('uInvChroma', 1 / (2 * sigCh * sigCh))
          .f('uAmountL', Math.min(1, s * 2.5))
          .f('uAmountC', Math.min(1, s * 6))
        this.draw()
        p.denKey = key
        p.denRegion = need
      }
      src = p.den
      srcKey = `d${key}`
    }

    // 2. Licht vervaagde helderheid: de grens tussen "fijn detail" (verscherpen)
    //    en "tekening" (structuur).
    let blurKey = ''
    const useBlur = a.sharpen > 0 || a.clarity !== 0
    if (useBlur) {
      blurKey = `${srcKey}|${a.sharpenRadius}`
      if (!p.blur) p.blur = createTex(gl, p.w, p.h, gl.R16F, { nearest: true })
      if (!p.blurTmp) p.blurTmp = createTex(gl, p.w, p.h, gl.R16F, { nearest: true })
      if (p.blurKey !== blurKey || !rectCovers(p.blurRegion, region)) {
        const sigma = clamp(a.sharpenRadius, 0.3, 4)
        const prog = this.must(S.FS_SHARP_BLUR, 'verscherpen')
        this.target(p.blurTmp, rectIntersect({ x: region.x, y: region.y - 13, w: region.w, h: region.h + 26 }, p.full))
        prog.tex('uSrc', 0, src.tex).f('uSigma', sigma).f('uFirst', 1)
        gl.uniform2i(prog.loc('uDir'), 1, 0)
        this.draw()
        this.target(p.blur, region)
        prog.tex('uSrc', 0, p.blurTmp.tex).f('uFirst', 0)
        gl.uniform2i(prog.loc('uDir'), 0, 1)
        this.draw()
        p.blurKey = blurKey
        p.blurRegion = region
      }
    }

    // 3. Randbewarend vervaagde helderheid voor Structuur en Lichte/Donkere delen.
    const radius = a.clarity !== 0 ? Math.max(4, Math.round(irisRadius * 0.05)) : Math.max(4, Math.round(Math.min(p.w, p.h) * 0.02))
    const clarKey = `${p.baseRev}|${radius}`
    if (p.clarKey !== clarKey || !p.clarA || !p.clarB) {
      const f = Math.max(1, radius / 6)
      const lw = Math.max(8, Math.ceil(p.w / f))
      const lh = Math.max(8, Math.ceil(p.h / f))
      if (!p.clarA || p.clarA.w !== lw || p.clarA.h !== lh) {
        deleteTex(gl, p.clarA)
        deleteTex(gl, p.clarB)
        p.clarA = createTex(gl, lw, lh, gl.R16F)
        p.clarB = createTex(gl, lw, lh, gl.R16F)
      }
      const A = p.clarA!
      const B = p.clarB!
      this.target(A)
      this.must(S.FS_LUMA_DOWN, 'structuur-klein').tex('uSrc', 0, p.base.tex).f('uInvSize', 1 / lw, 1 / lh)
      this.draw()
      const step = (radius * lw) / p.w / 4
      const bil = this.must(S.FS_BILATERAL, 'structuur').f('uInvSize', 1 / lw, 1 / lh).f('uInvRange', 1 / (2 * 0.1 * 0.1))
      this.target(B)
      bil.tex('uSrc', 0, A.tex).f('uStep', step, 0)
      this.draw()
      this.target(A)
      bil.tex('uSrc', 0, B.tex).f('uStep', 0, step)
      this.draw()
      p.clarKey = clarKey
    }

    // 4. Licht, kleur en detail.
    const evenKey = even ? `${p.evenRev}:${evenAmount}` : ''
    const devKey = [srcKey, blurKey, clarKey, evenKey, a.exposure, a.contrast, a.highlights, a.shadows, a.saturation, a.vibrance, a.temperature, a.tint, a.clarity, a.sharpen].join('|')
    if (!p.dev) p.dev = createTex(gl, p.w, p.h, gl.RGBA16F, { mips: true })
    if (p.devKey !== devKey || !rectCovers(p.devRegion, region)) {
      const wb = whiteBalanceGains(a.temperature, a.tint)
      this.target(p.dev, region)
      this.must(S.FS_DEVELOP, 'ontwikkelen')
        .tex('uSrc', 0, src.tex)
        .tex('uBlur', 1, (useBlur ? p.blur! : this.blackTex()).tex)
        .tex('uBase', 2, p.clarA!.tex)
        .tex('uEven', 4, (even ?? this.blackTex()).tex)
        .f('uEvenIris', ei.cx, ei.cy, Math.max(ei.rx, 1e-3), Math.max(ei.ry, 1e-3))
        .f('uEvenRot', Math.cos(ei.rotation), Math.sin(ei.rotation))
        .f('uEvenAmount', even ? evenAmount : 0)
        .f('uUseBlur', useBlur ? 1 : 0)
        .f('uInvSize', 1 / p.w, 1 / p.h)
        .f('uWb', wb[0], wb[1], wb[2])
        .f('uGain', 2 ** a.exposure)
        .f('uContrastK', contrastPower(a.contrast))
        .f('uHighlights', a.highlights / 100)
        .f('uShadows', a.shadows / 100)
        .f('uSaturation', a.saturation / 100)
        .f('uVibrance', (a.vibrance / 100) * (a.vibrance > 0 ? 1 : 0.8))
        .f('uClarity', a.clarity / 100)
        .f('uSharpen', a.sharpen > 0 ? (a.sharpen / 100) * 2.2 : 0)
      this.draw()
      genMips(gl, p.dev)
      p.devKey = devKey
      p.devRegion = region
    }
    return p.dev
  }

  // -------------------------------------------------------------------------
  // Masker (automatisch masker + penseelstreken)
  // -------------------------------------------------------------------------

  private drawStroke(t: Tex, stroke: BrushStroke, p: Pipe, scale: number) {
    const gl = this.gl
    const pts = stroke.points
    const n = pts.length >> 1
    if (n === 0) return
    const r = Math.max(0.5, stroke.size / 2)
    const aa = 1.5 / scale
    const inner = Math.min(r * (1 - clamp(stroke.softness, 0, 1)), r - aa)
    const segs = Math.max(1, n - 1)
    const data = new Float32Array(segs * 36)
    const pad = r + 2
    for (let i = 0; i < segs; i++) {
      const ax = pts[i * 2]
      const ay = pts[i * 2 + 1]
      const bx = n === 1 ? ax : pts[i * 2 + 2]
      const by = n === 1 ? ay : pts[i * 2 + 3]
      const x0 = Math.min(ax, bx) - pad
      const x1 = Math.max(ax, bx) + pad
      const y0 = Math.min(ay, by) - pad
      const y1 = Math.max(ay, by) + pad
      const corners = [x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1]
      for (let k = 0; k < 6; k++) data.set([corners[k * 2], corners[k * 2 + 1], ax, ay, bx, by], i * 36 + k * 6)
    }
    if (!this.strokeVao) {
      this.strokeVao = gl.createVertexArray()
      this.strokeBuf = gl.createBuffer()
      gl.bindVertexArray(this.strokeVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.strokeBuf)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8)
    }
    this.target(t)
    gl.bindVertexArray(this.strokeVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.strokeBuf)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW)
    this.must(S.FS_STROKE, 'penseel', S.VS_STROKE)
      .f('uInvPhoto', 1 / p.w, 1 / p.h)
      .f('uRadius', r)
      .f('uInner', inner)
      .f('uErase', stroke.mode === 'erase' ? 1 : 0)
    gl.enable(gl.BLEND)
    gl.blendEquation(stroke.mode === 'erase' ? gl.MIN : gl.MAX)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.drawArrays(gl.TRIANGLES, 0, segs * 6)
    gl.blendEquation(gl.FUNC_ADD)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(null)
  }

  /** Het masker van een iris: 1 = verborgen. Werkt bij: alleen de laatste streek wordt opnieuw getekend. */
  private ensureMask(p: Pipe, iris: IrisItem): Tex {
    const gl = this.gl
    const g = iris.geometry
    const strokes = g.maskStrokes
    const n = strokes.length
    const auto = g.autoMaskId ? assets.getMask(g.autoMaskId) : undefined
    const autoKey = auto && g.autoMaskId ? `${g.autoMaskId}:${assets.version(g.autoMaskId)}` : ''
    let m = p.mask
    if (!m) {
      const scale = Math.min(1, MASK_MAX / Math.max(p.w, p.h), this.maxTex / Math.max(p.w, p.h))
      const mw = Math.max(1, Math.round(p.w * scale))
      const mh = Math.max(1, Math.round(p.h * scale))
      m = p.mask = {
        irisId: '', autoKey: '', scale,
        a: createTex(gl, mw, mh, gl.R8), b: createTex(gl, mw, mh, gl.R8),
        committed: [], rev: 0, finalStroke: null, finalRev: -1, finalCount: -1,
      }
    }
    const stable = n > 0 ? strokes.slice(0, n - 1) : []
    if (m.irisId !== iris.id || m.autoKey !== autoKey || m.rev === 0 || !isPrefix(m.committed, stable)) {
      // Opnieuw beginnen vanaf het automatische masker.
      this.target(m.a)
      if (auto && auto.width <= this.maxTex && auto.height <= this.maxTex) {
        const t = createTex(gl, auto.width, auto.height, gl.R8, { target: false })
        gl.bindTexture(gl.TEXTURE_2D, t.tex)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, auto.width, auto.height, gl.RED, gl.UNSIGNED_BYTE, auto.data)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
        this.must(S.FS_COPY, 'kopie').tex('uSrc', 0, t.tex).f('uInvSize', 1 / m.a.w, 1 / m.a.h).f('uPremultiply', 0).f('uRedOnly', 1)
        this.draw()
        deleteTex(gl, t)
      } else {
        gl.clearColor(0, 0, 0, 1)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
      m.irisId = iris.id
      m.autoKey = autoKey
      m.committed = []
      m.rev = ++this.rev
    }
    for (let i = m.committed.length; i < stable.length; i++) {
      this.drawStroke(m.a, stable[i], p, m.scale)
      m.committed.push(stable[i])
      m.rev = ++this.rev
    }
    if (n === 0) return m.a
    const last = strokes[n - 1]
    if (m.finalStroke !== last || m.finalRev !== m.rev || m.finalCount !== n) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, m.a.fbo)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, m.b.fbo)
      gl.disable(gl.SCISSOR_TEST)
      gl.blitFramebuffer(0, 0, m.a.w, m.a.h, 0, 0, m.a.w, m.a.h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
      this.drawStroke(m.b, last, p, m.scale)
      m.finalStroke = last
      m.finalRev = m.rev
      m.finalCount = n
    }
    return m.b
  }

  private setCutout(prog: Program, iris: IrisItem, mask: Tex, p: Pipe, applyAdjustments: boolean) {
    const g = iris.geometry
    const pb = applyAdjustments ? clamp(iris.adjustments.pupilBlack / 100, 0, 1) : 0
    prog
      .f('uIris', g.iris.cx, g.iris.cy, Math.max(g.iris.rx, 1e-3), Math.max(g.iris.ry, 1e-3))
      .f('uIrisRot', Math.cos(g.iris.rotation), Math.sin(g.iris.rotation))
      .f('uPupil', g.pupil.cx, g.pupil.cy, Math.max(g.pupil.rx, 1e-3), Math.max(g.pupil.ry, 1e-3))
      .f('uPupilRot', Math.cos(g.pupil.rotation), Math.sin(g.pupil.rotation))
      .f('uFeather', clamp(g.feather, 0, 0.6))
      .f('uPupilFeather', clamp(g.pupilFeather, 0, 0.6))
      // Zonder bewerkingen (voor/na) blijft de pupil zoals op de foto.
      .f('uPupilFill', !applyAdjustments || pb > 0 ? 1 : 0)
      .f('uPupilBlack', pb)
      .f('uInvPhoto', 1 / p.w, 1 / p.h)
      .tex('uMask', 3, mask.tex)
  }

  // -------------------------------------------------------------------------
  // Foto tonen (stappen 1 t/m 3)
  // -------------------------------------------------------------------------

  drawPhoto(opts: DrawPhotoOptions) {
    if (this.disposed) return
    this.lastDraw = () => this.drawPhoto(opts)
    const gl = this.gl
    const canvas = this.canvas
    if (!canvas.width || !canvas.height) return
    const iris = opts.project.irises.find((i) => i.id === opts.irisId)
    const p = iris ? this.ensurePipe(opts.project, iris) : null
    if (!iris || !p) {
      this.target(null)
      gl.clearColor(STAGE_BG[0], STAGE_BG[1], STAGE_BG[2], 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }
    const region = opts.cutout === 'cut' ? irisRegion(iris.geometry.iris, p.w, p.h) : p.full
    const tex = opts.applyAdjustments ? this.ensureDev(p, iris, region) : p.base
    const mask = opts.cutout === 'none' ? this.blackTex() : this.ensureMask(p, iris)
    const dpr = canvas.clientWidth ? canvas.width / canvas.clientWidth : 1
    const bg = hexToLinear('#0e0e0e')
    this.target(null)
    const prog = this.must(S.FS_PHOTO, 'foto')
    prog
      .tex('uTex', 0, tex.tex)
      .f('uCanvasH', canvas.height)
      .f('uT', opts.view.tx * dpr, opts.view.ty * dpr)
      .f('uScale', Math.max(1e-6, opts.view.scale * dpr))
      .i('uMode', opts.cutout === 'cut' ? 2 : opts.cutout === 'overlay' ? 1 : 0)
      .f('uBg', bg[0], bg[1], bg[2])
      .f('uCutBg', CUT_BG[0], CUT_BG[1], CUT_BG[2])
    this.setCutout(prog, iris, mask, p, opts.applyAdjustments)
    this.draw()
  }

  // -------------------------------------------------------------------------
  // Ontwikkelde iris
  // -------------------------------------------------------------------------

  private pupilRadius(iris: IrisItem): number {
    return clamp(ellipseRadius(iris.geometry.pupil) / Math.max(1e-3, ellipseRadius(iris.geometry.iris)), 0.02, 0.95)
  }

  private computeRing(tex: Tex, pupilRadius: number): { ring: Tex; avg: [number, number, number] } {
    const gl = this.gl
    if (!this.ringTmp) this.ringTmp = createTex(gl, 256, 1, gl.RGBA16F, { nearest: true })
    this.target(this.ringTmp)
    this.must(S.FS_RING, 'ring')
      .tex('uTex', 0, tex.tex)
      .f('uLod', tex.mips ? Math.max(0, Math.log2(Math.max(tex.w, tex.h) / 256)) : 0)
      .f('uPupilR', pupilRadius)
    this.draw()
    const raw = new Float32Array(256 * 4)
    gl.readPixels(0, 0, 256, 1, gl.RGBA, gl.FLOAT, raw)
    // Lichtkleuren: de tint van de iris, maar duidelijk gekleurd en even helder.
    const { ring, avg } = ringLightColors(finishRing(raw).ring)
    const t = createTex(gl, 256, 1, gl.RGBA16F, { repeat: true, target: false })
    gl.bindTexture(gl.TEXTURE_2D, t.tex)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.FLOAT, ring)
    return { ring: t, avg }
  }

  private buildDev(project: Project, iris: IrisItem, size: number): Dev | null {
    const gl = this.gl
    const p = this.ensurePipe(project, iris)
    if (!p) return null
    const region = irisRegion(iris.geometry.iris, p.w, p.h)
    const src = this.ensureDev(p, iris, region)
    const mask = this.ensureMask(p, iris)
    const s = Math.max(16, Math.min(Math.round(size), this.maxTex))
    const tex = createTex(gl, s, s, gl.RGBA16F, { mips: true })
    this.target(tex)
    const prog = this.must(S.FS_DEVELOPED, 'iris')
    prog.tex('uTex', 0, src.tex).f('uOrigin', 0, 0).f('uSize', s).f('uEncode', 0)
    this.setCutout(prog, iris, mask, p, true)
    this.draw()
    genMips(gl, tex)
    const pupilRadius = this.pupilRadius(iris)
    return { tex, pupilRadius, ...this.computeRing(tex, pupilRadius) }
  }

  /** Een al ontwikkelde iris (bijvoorbeeld opgeschaald) als texture. */
  private uploadDev(raster: Raster, iris: IrisItem): Dev {
    const gl = this.gl
    let r = raster
    const limit = Math.min(this.maxTex, 8192)
    while (r.width > limit || r.height > limit) r = halveRaster(r)
    const straight = createTex(gl, r.width, r.height, gl.RGBA16F, { target: false, nearest: true })
    this.uploadRaster(straight, r)
    const tex = createTex(gl, r.width, r.height, gl.RGBA16F, { mips: true })
    this.target(tex)
    this.must(S.FS_COPY, 'kopie').tex('uSrc', 0, straight.tex).f('uInvSize', 1 / r.width, 1 / r.height).f('uPremultiply', 1).f('uRedOnly', 0)
    this.draw()
    deleteTex(gl, straight)
    genMips(gl, tex)
    const pupilRadius = this.pupilRadius(iris)
    return { tex, pupilRadius, ...this.computeRing(tex, pupilRadius) }
  }

  private freeDev(d: Dev) {
    deleteTex(this.gl, d.tex)
    deleteTex(this.gl, d.ring)
  }

  /** De ontwikkelde iris voor het voorbeeld; blijft bewaard tot de iris verandert. */
  private previewDev(project: Project, iris: IrisItem): Dev | null {
    const g = iris.geometry
    let assetKey = `${iris.photoId}:${assets.version(iris.photoId)}`
    if (g.autoMaskId) assetKey += `|${g.autoMaskId}:${assets.version(g.autoMaskId)}`
    for (const hp of iris.healPatches) assetKey += `|${hp.assetId}:${assets.version(hp.assetId)}`
    const e = this.devCache.get(iris.id)
    if (e && e.geometry === g && e.adjustments === iris.adjustments && e.healPatches === iris.healPatches && e.assetKey === assetKey) return e.dev
    if (e) {
      this.freeDev(e.dev)
      this.devCache.delete(iris.id)
    }
    const size = Math.min(PREVIEW_DEV_MAX, nativeDevelopedSize(g.iris, DEVELOPED_MARGIN))
    const dev = this.buildDev(project, iris, size)
    if (!dev) return null
    this.devCache.set(iris.id, { dev, geometry: g, adjustments: iris.adjustments, healPatches: iris.healPatches, assetKey })
    return dev
  }

  async renderDevelopedIris(project: Project, irisId: Id, size?: number): Promise<Raster> {
    if (this.disposed) throw new Error('Het werkvenster is gesloten')
    const gl = this.gl
    const iris = project.irises.find((i) => i.id === irisId)
    if (!iris) throw new Error('Deze iris bestaat niet meer')
    const p = this.ensurePipe(project, iris)
    if (!p) throw new Error('De foto van deze iris is niet geladen')
    const side = Math.max(1, Math.round(size ?? nativeDevelopedSize(iris.geometry.iris, DEVELOPED_MARGIN)))
    const region = irisRegion(iris.geometry.iris, p.w, p.h)
    const src = this.ensureDev(p, iris, region)
    const mask = this.ensureMask(p, iris)
    const out = allocRaster(side, side)
    const t = this.tileTargets()
    const buf = new Float32Array(TILE * TILE * 4)
    for (let y = 0; y < side; y += TILE) {
      for (let x = 0; x < side; x += TILE) {
        const tw = Math.min(TILE, side - x)
        const th = Math.min(TILE, side - y)
        this.target(t.enc, { x: 0, y: 0, w: tw, h: th })
        const prog = this.must(S.FS_DEVELOPED, 'iris')
        prog.tex('uTex', 0, src.tex).f('uOrigin', x, y).f('uSize', side).f('uEncode', 1)
        this.setCutout(prog, iris, mask, p, true)
        this.draw()
        gl.readPixels(0, 0, tw, th, gl.RGBA, gl.FLOAT, buf)
        storeTile(out, buf, x, y, tw, th, false)
      }
    }
    return out
  }

  // -------------------------------------------------------------------------
  // Compositie
  // -------------------------------------------------------------------------

  private tileTargets() {
    if (!this.tiles) {
      const gl = this.gl
      const mk = () => createTex(gl, TILE, TILE, gl.RGBA32F, { nearest: true })
      this.tiles = { cur: mk(), tmp: mk(), enc: mk() }
    }
    return this.tiles
  }

  private backgroundImage(comp: Composition, sceneW: number, sceneH: number): { tex: Tex; rect: Rect } | null {
    const gl = this.gl
    const bg = comp.background
    const raster = bg.imageId ? assets.getRaster(bg.imageId) : undefined
    if (!raster || !bg.imageId) return null
    const key = `${bg.imageId}:${assets.version(bg.imageId)}`
    if (this.bgImg?.key !== key) {
      deleteTex(gl, this.bgImg?.tex)
      this.bgImg = null
      let r = raster
      while (r.width > this.maxTex || r.height > this.maxTex) r = halveRaster(r)
      const tex = createTex(gl, r.width, r.height, gl.RGBA16F, { mips: true, target: false })
      this.uploadRaster(tex, r)
      genMips(gl, tex)
      this.bgImg = { key, tex }
    }
    const img = this.bgImg.tex
    const rect = backgroundImageRect(bg.imageFit, img.w, img.h, sceneW, sceneH)
    const sigma = (clamp(bg.imageBlur, 0, 1) * BG_BLUR_MAX) / (rect.w / img.w)
    if (sigma < 0.3) return { tex: img, rect }
    const bkey = `${key}|${sigma.toFixed(2)}`
    if (this.bgBlur?.key !== bkey) {
      deleteTex(gl, this.bgBlur?.tex)
      const f = Math.max(1, sigma / 3)
      const lw = Math.max(8, Math.round(img.w / f))
      const lh = Math.max(8, Math.round(img.h / f))
      const a = createTex(gl, lw, lh, gl.RGBA16F)
      const b = createTex(gl, lw, lh, gl.RGBA16F)
      this.target(a)
      this.must(S.FS_COPY, 'kopie').tex('uSrc', 0, img.tex).f('uInvSize', 1 / lw, 1 / lh).f('uPremultiply', 0).f('uRedOnly', 0)
      this.draw()
      const g = this.must(S.FS_GAUSS, 'vervagen').f('uInvSize', 1 / lw, 1 / lh).f('uSigma', Math.max(0.3, (sigma * lw) / img.w))
      this.target(b)
      g.tex('uSrc', 0, a.tex).f('uDir', 1, 0)
      this.draw()
      this.target(a)
      g.tex('uSrc', 0, b.tex).f('uDir', 0, 1)
      this.draw()
      deleteTex(gl, b)
      this.bgBlur = { key: bkey, tex: a }
    }
    return { tex: this.bgBlur.tex, rect }
  }

  /** Tekst als afbeelding (alleen dekking; de kleur komt in de shader). */
  private textEntry(ctx: CompCtx, layer: TextLayer): TextEntry | null {
    const gl = this.gl
    const pps = 1 / ctx.pxToScene[1]
    const fontPx = layer.size * COMP_SHORT_SIDE * pps
    if (!layer.text.trim() || !(fontPx >= 0.5)) return null
    const family = layer.font || 'sans-serif'
    let ready = true
    try {
      const spec = `${Math.max(1, Math.round(fontPx))}px ${family}`
      ready = document.fonts.check(spec)
      const req = `16px ${family}`
      if (!ready && !this.fontRequests.has(req)) {
        this.fontRequests.add(req)
        void document.fonts.load(req).then(
          () => !this.disposed && this.lastDraw?.(),
          () => {},
        )
      }
    } catch {
      /* onbekende lettertype-notatie: de browser kiest een vervanger */
    }
    const key = [layer.text, family, fontPx.toFixed(2), layer.letterSpacing, layer.align, ready].join('\u0001')
    const hit = ctx.texts.get(key)
    if (hit) {
      hit.used = this.frameNo
      return hit
    }
    const limit = Math.min(this.maxTex, 8192)
    const lines = layer.text.split('\n')
    const cv = document.createElement('canvas')
    const c2 = cv.getContext('2d')
    if (!c2) return null
    let px = fontPx
    let W = 0
    let H = 0
    let pad = 0
    let widths: number[] = []
    const native: boolean = 'letterSpacing' in (c2 as object)
    const setup = () => {
      c2.font = `${px}px ${family}`
      if (native) c2.letterSpacing = `${layer.letterSpacing * px}px`
    }
    const lineWidth = (line: string) => {
      if (native) return Math.max(0, c2.measureText(line).width - (line.length ? layer.letterSpacing * px : 0))
      let w = 0
      for (const ch of line) w += c2.measureText(ch).width + layer.letterSpacing * px
      return Math.max(0, w - (line.length ? layer.letterSpacing * px : 0))
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      setup()
      widths = lines.map(lineWidth)
      pad = Math.ceil(px * 0.35) + 2
      W = Math.ceil(Math.max(1, ...widths)) + 2 * pad
      H = Math.ceil(lines.length * px * 1.25) + 2 * pad
      if (Math.max(W, H) <= limit) break
      px *= (limit - 8) / Math.max(W, H)
    }
    W = Math.min(W, limit)
    H = Math.min(H, limit)
    cv.width = W
    cv.height = H
    setup()
    c2.fillStyle = '#ffffff'
    c2.textBaseline = 'middle'
    c2.textAlign = 'left'
    lines.forEach((line, i) => {
      const y = pad + (i + 0.5) * px * 1.25
      let x = layer.align === 'left' ? pad : layer.align === 'center' ? (W - widths[i]) / 2 : W - pad - widths[i]
      if (native) c2.fillText(line, x, y)
      else
        for (const ch of line) {
          c2.fillText(ch, x, y)
          x += c2.measureText(ch).width + layer.letterSpacing * px
        }
    })
    const tex = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    // Van tekstpixels naar scene-eenheden.
    const k = fontPx / px / pps
    const scene = compSceneSize(ctx.comp)
    const ax = layer.x * scene.width
    const ay = layer.y * scene.height
    const w = W * k
    const h = H * k
    const x = layer.align === 'left' ? ax - pad * k : layer.align === 'center' ? ax - w / 2 : ax - w + pad * k
    const entry: TextEntry = { tex, rect: { x, y: ay - h / 2, w, h }, used: this.frameNo }
    ctx.texts.set(key, entry)
    return entry
  }

  /** Scene-rechthoek naar doelpixels, naar buiten afgerond. */
  private sceneRectToPx(ctx: CompCtx, x0: number, y0: number, x1: number, y1: number): Rect {
    const px0 = Math.floor(x0 / ctx.pxToScene[0] - ctx.origin[0])
    const py0 = Math.floor(y0 / ctx.pxToScene[1] - ctx.origin[1])
    const px1 = Math.ceil(x1 / ctx.pxToScene[0] - ctx.origin[0])
    const py1 = Math.ceil(y1 / ctx.pxToScene[1] - ctx.origin[1])
    return { x: px0, y: py0, w: px1 - px0, h: py1 - py0 }
  }

  /** Een laag over het doel mengen, binnen `rect` (doelpixels). */
  private blendPass(ctx: CompCtx, prog: Program, rect: Rect, opacity: number, blend: BlendMode, setUniforms: (p: Program) => void) {
    const gl = this.gl
    const r = rectIntersect(ctx.frame, rect)
    if (r.w <= 0 || r.h <= 0 || !(opacity > 0)) return
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, ctx.cur.fbo)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, ctx.tmp.fbo)
    gl.disable(gl.SCISSOR_TEST)
    gl.blitFramebuffer(r.x, r.y, r.x + r.w, r.y + r.h, r.x, r.y, r.x + r.w, r.y + r.h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    this.target(ctx.cur, r)
    prog
      .use()
      .tex('uC_dst', 0, ctx.tmp.tex)
      .f('uC_origin', ctx.origin[0], ctx.origin[1])
      .f('uC_pxToScene', ctx.pxToScene[0], ctx.pxToScene[1])
      .f('uC_opacity', clamp(opacity, 0, 1))
      .i('uC_blend', BLEND_INDEX[blend] ?? 0)
    setUniforms(prog)
    this.draw()
  }

  private setLocal(prog: Program, comp: Composition, pl: Placement) {
    const s = placementInScene(comp, pl)
    prog.f('uC_center', s.cx, s.cy).f('uC_radius', Math.max(1e-3, s.radius)).f('uC_rot', Math.cos(pl.rotation), Math.sin(pl.rotation))
  }

  private drawEffects(ctx: CompCtx, which: EffectLayer['layer']) {
    for (const layer of ctx.comp.effects) {
      if (!layer.enabled || layer.layer !== which || !(layer.opacity > 0)) continue
      const def = getEffect(layer.kind)
      if (!def) continue
      const prog = this.program(S.effectShaderSource(EFFECT_UNIFORMS_GLSL, EFFECT_COMMON_GLSL, def.glsl), `effect ${layer.kind}`)
      if (!prog) continue
      const params = new Float32Array(8)
      def.params.slice(0, 8).forEach((d, i) => {
        const v = layer.params?.[d.key]
        params[i] = typeof v === 'number' && Number.isFinite(v) ? v : d.default
      })
      const color = hexToLinear(layer.color)
      for (const pl of ctx.comp.placements) {
        if (layer.target !== 'all' && layer.target !== pl.irisId) continue
        const dev = ctx.devs.get(pl.irisId)
        if (!dev) continue
        this.blendPass(ctx, prog, ctx.frame, layer.opacity, layer.blend, (p) => {
          this.setLocal(p, ctx.comp, pl)
          p.f('u_strength', clamp(layer.strength, 0, 1))
            .f('u_size', layer.size)
            .f('u_color', color[0], color[1], color[2])
            .f('u_useIrisColors', layer.useIrisColors ? 1 : 0)
            .f('u_seed', layer.seed)
            .fv1('u_params', params)
            .f('u_irisAvg', dev.avg[0], dev.avg[1], dev.avg[2])
            .f('u_pupilRadius', dev.pupilRadius)
            .tex('u_irisRing', 1, dev.ring.tex)
        })
      }
    }
  }

  /** Bouwt de hele compositie op in ctx.cur (lineair licht). */
  private composeLayers(ctx: CompCtx) {
    const comp = ctx.comp
    const scene = compSceneSize(comp)
    const bg = comp.background

    // Achtergrond.
    const img = bg.kind === 'image' ? this.backgroundImage(comp, scene.width, scene.height) : null
    const color = hexToLinear(bg.color)
    const stops = packStops(bg.gradient.stops)
    const ang = (bg.gradient.angle * Math.PI) / 180
    this.target(ctx.cur, ctx.frame)
    const bp = this.must(S.FS_BACKGROUND, 'achtergrond')
    bp.f('uC_origin', ctx.origin[0], ctx.origin[1])
      .f('uC_pxToScene', ctx.pxToScene[0], ctx.pxToScene[1])
      .i('uKind', bg.kind === 'gradient' ? 1 : img ? 2 : 0)
      .f('uColor', color[0], color[1], color[2])
      .f('uScene', scene.width, scene.height)
      .i('uGradType', bg.gradient.type === 'linear' ? 0 : 1)
      .f('uGradDir', Math.cos(ang), Math.sin(ang))
      .i('uStopCount', stops.count)
      .fv4('uStops', stops.data)
      .f('uDim', clamp(bg.imageDim, 0, 1))
      .tex('uImg', 0, (img?.tex ?? this.blackTex()).tex)
    if (img) bp.f('uImgRect', img.rect.x, img.rect.y, img.rect.w, img.rect.h)
    else bp.f('uImgRect', 0, 0, 1, 1)
    this.draw()

    this.drawEffects(ctx, 'behind')

    // Irissen.
    const irisProg = this.must(S.FS_COMP_IRIS, 'iris-laag')
    for (const pl of comp.placements) {
      const dev = ctx.devs.get(pl.irisId)
      if (!dev) continue
      const s = placementInScene(comp, pl)
      const reach = s.radius * DEVELOPED_MARGIN * Math.SQRT2 + 2 * Math.max(ctx.pxToScene[0], ctx.pxToScene[1])
      const rect = this.sceneRectToPx(ctx, s.cx - reach, s.cy - reach, s.cx + reach, s.cy + reach)
      this.blendPass(ctx, irisProg, rect, pl.opacity, pl.blend, (p) => {
        this.setLocal(p, comp, pl)
        p.tex('uTex', 1, dev.tex.tex)
        if (pl.clip) p.f('uClip', 1, Math.cos(pl.clip.angle), Math.sin(pl.clip.angle), pl.clip.offset).f('uClipSoft', Math.max(0, pl.clip.softness))
        else p.f('uClip', 0, 1, 0, 0).f('uClipSoft', 0)
      })
    }

    this.drawEffects(ctx, 'front')

    // Teksten.
    const textProg = this.must(S.FS_COMP_TEXT, 'tekst')
    for (const layer of comp.texts) {
      if (!(layer.opacity > 0)) continue
      const e = this.textEntry(ctx, layer)
      if (!e) continue
      const col = hexToLinear(layer.color)
      const rect = this.sceneRectToPx(ctx, e.rect.x, e.rect.y, e.rect.x + e.rect.w, e.rect.y + e.rect.h)
      this.blendPass(ctx, textProg, rect, layer.opacity, 'normal', (p) => {
        p.tex('uTex', 1, e.tex).f('uRect', e.rect.x, e.rect.y, e.rect.w, e.rect.h).f('uColor', col[0], col[1], col[2])
      })
    }
  }

  drawComposition(opts: DrawCompositionOptions) {
    if (this.disposed) return
    this.lastDraw = () => this.drawComposition(opts)
    const gl = this.gl
    const canvas = this.canvas
    const W = canvas.width
    const H = canvas.height
    if (!W || !H) return
    this.frameNo++
    const comp = opts.project.composition
    const dpr = canvas.clientWidth ? W / canvas.clientWidth : 1
    const scale = Math.max(1e-6, opts.view.scale * dpr)
    const tx = opts.view.tx * dpr
    const ty = opts.view.ty * dpr
    const scene = compSceneSize(comp)

    if (!this.preview || this.preview.cur.w !== W || this.preview.cur.h !== H) {
      deleteTex(gl, this.preview?.cur)
      deleteTex(gl, this.preview?.tmp)
      this.preview = { cur: createTex(gl, W, H, gl.RGBA16F, { nearest: true }), tmp: createTex(gl, W, H, gl.RGBA16F, { nearest: true }) }
    }

    // Ontwikkelde irissen; wat niet meer bestaat wordt opgeruimd.
    const devs = new Map<Id, Dev>()
    for (const pl of comp.placements) {
      if (devs.has(pl.irisId)) continue
      const iris = opts.project.irises.find((i) => i.id === pl.irisId)
      const dev = iris ? this.previewDev(opts.project, iris) : null
      if (dev) devs.set(pl.irisId, dev)
    }
    for (const [id, e] of this.devCache) {
      if (!opts.project.irises.some((i) => i.id === id)) {
        this.freeDev(e.dev)
        this.devCache.delete(id)
      }
    }

    const x0 = Math.round(tx)
    const y0 = Math.round(ty)
    const x1 = Math.round(tx + scene.width * scale)
    const y1 = Math.round(ty + scene.height * scale)
    const frame = rectIntersect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, { x: 0, y: 0, w: W, h: H })
    if (frame.w > 0 && frame.h > 0) {
      this.composeLayers({
        comp, cur: this.preview.cur, tmp: this.preview.tmp, frame,
        origin: [-tx, -ty], pxToScene: [1 / scale, 1 / scale],
        devs, texts: this.previewTexts,
      })
    }
    for (const [k, e] of this.previewTexts) {
      if (e.used !== this.frameNo) {
        gl.deleteTexture(e.tex)
        this.previewTexts.delete(k)
      }
    }

    this.target(null)
    this.must(S.FS_PRESENT, 'tonen')
      .tex('uSrc', 0, this.preview.cur.tex)
      .f('uCanvasH', H)
      .f('uFrame', x0, y0, x1, y1)
      .f('uShowFrame', opts.showFrame ? 1 : 0)
      .f('uBg', STAGE_BG[0], STAGE_BG[1], STAGE_BG[2])
    this.draw()
  }

  async renderComposition(opts: RenderCompositionOptions): Promise<Raster> {
    if (this.disposed) throw new Error('Het werkvenster is gesloten')
    const gl = this.gl
    const { project } = opts
    const comp = project.composition
    const widthPx = Math.max(1, Math.round(opts.widthPx))
    const heightPx = Math.max(1, Math.round(opts.heightPx))
    if (opts.signal?.aborted) throw abortError()
    const out = allocRaster(widthPx, heightPx)
    const scene = compSceneSize(comp)
    const pxToScene: [number, number] = [scene.width / widthPx, scene.height / heightPx]
    const devs = new Map<Id, Dev>()
    const texts = new Map<string, TextEntry>()
    try {
      // Alle irissen eerst ontwikkelen (in een keer, voor de eerste pauze).
      for (const pl of comp.placements) {
        if (devs.has(pl.irisId)) continue
        const iris = project.irises.find((i) => i.id === pl.irisId)
        if (!iris) continue
        const override = opts.developedOverrides?.get(pl.irisId)
        let dev: Dev | null
        if (override) {
          dev = this.uploadDev(override, iris)
        } else {
          let needed = 0
          for (const q of comp.placements) {
            if (q.irisId === pl.irisId) needed = Math.max(needed, ((q.size * COMP_SHORT_SIDE) / Math.min(pxToScene[0], pxToScene[1])) * DEVELOPED_MARGIN)
          }
          // Nooit kleiner dan in het voorbeeld, zodat klein en groot hetzelfde plaatje geven.
          dev = this.buildDev(project, iris, Math.min(nativeDevelopedSize(iris.geometry.iris, DEVELOPED_MARGIN), Math.max(Math.ceil(needed), PREVIEW_DEV_MAX)))
        }
        if (dev) devs.set(pl.irisId, dev)
      }
      const buf = new Float32Array(TILE * TILE * 4)
      const total = Math.ceil(widthPx / TILE) * Math.ceil(heightPx / TILE)
      let done = 0
      opts.onProgress?.(0)
      for (let y = 0; y < heightPx; y += TILE) {
        for (let x = 0; x < widthPx; x += TILE) {
          if (opts.signal?.aborted) throw abortError()
          if (this.disposed || gl.isContextLost()) throw new Error('Het werkvenster is gesloten')
          const tiles = this.tileTargets()
          const tw = Math.min(TILE, widthPx - x)
          const th = Math.min(TILE, heightPx - y)
          const frame = { x: 0, y: 0, w: tw, h: th }
          this.composeLayers({ comp, cur: tiles.cur, tmp: tiles.tmp, frame, origin: [x, y], pxToScene, devs, texts })
          this.target(tiles.enc, frame)
          this.must(S.FS_ENCODE, 'uitvoer').tex('uSrc', 0, tiles.cur.tex)
          this.draw()
          gl.readPixels(0, 0, tw, th, gl.RGBA, gl.FLOAT, buf)
          storeTile(out, buf, x, y, tw, th, true)
          done++
          opts.onProgress?.(done / total)
          if (done < total) await new Promise<void>((r) => setTimeout(r, 0))
        }
      }
      return out
    } finally {
      if (!this.disposed) {
        for (const d of devs.values()) this.freeDev(d)
        for (const e of texts.values()) gl.deleteTexture(e.tex)
      }
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    this.canvas.removeEventListener('webglcontextlost', this.onLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored)
    this.lastDraw = null
    this.freePipe()
    for (const e of this.devCache.values()) this.freeDev(e.dev)
    for (const e of this.previewTexts.values()) gl.deleteTexture(e.tex)
    for (const t of [this.black, this.ringTmp, this.preview?.cur, this.preview?.tmp, this.tiles?.cur, this.tiles?.tmp, this.tiles?.enc, this.bgImg?.tex, this.bgBlur?.tex]) deleteTex(gl, t)
    for (const p of this.programs.values()) if (p) gl.deleteProgram(p.handle)
    if (this.strokeVao) gl.deleteVertexArray(this.strokeVao)
    if (this.strokeBuf) gl.deleteBuffer(this.strokeBuf)
    this.forget()
    // De context zelf blijft bestaan, zodat het canvas opnieuw gebruikt kan worden.
    this.resetState()
  }
}

function allocRaster(width: number, height: number): Raster {
  try {
    return { width, height, data: new Uint16Array(width * height * 4) }
  } catch {
    throw new Error('Er is niet genoeg geheugen vrij voor een afbeelding van dit formaat.')
  }
}

/** Zet een uitgelezen tegel (float, sRGB-gecodeerd) in het resultaat. */
function storeTile(out: Raster, buf: Float32Array, x0: number, y0: number, tw: number, th: number, opaque: boolean) {
  const data = out.data
  for (let y = 0; y < th; y++) {
    let o = ((y0 + y) * out.width + x0) * 4
    let i = y * tw * 4
    for (let x = 0; x < tw; x++, o += 4, i += 4) {
      const r = buf[i]
      const g = buf[i + 1]
      const b = buf[i + 2]
      data[o] = r >= 1 ? 65535 : r > 0 ? (r * 65535 + 0.5) | 0 : 0
      data[o + 1] = g >= 1 ? 65535 : g > 0 ? (g * 65535 + 0.5) | 0 : 0
      data[o + 2] = b >= 1 ? 65535 : b > 0 ? (b * 65535 + 0.5) | 0 : 0
      if (opaque) data[o + 3] = 65535
      else {
        const a = buf[i + 3]
        data[o + 3] = a >= 1 ? 65535 : a > 0 ? (a * 65535 + 0.5) | 0 : 0
      }
    }
  }
}

/** Halveert een Raster (alleen nodig als een afbeelding groter is dan de videokaart aankan). */
function halveRaster(r: Raster): Raster {
  const w = Math.max(1, r.width >> 1)
  const h = Math.max(1, r.height >> 1)
  const out = new Uint16Array(w * h * 4)
  const src = r.data
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(r.height - 1, y * 2)
    const y1 = Math.min(r.height - 1, y * 2 + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(r.width - 1, x * 2)
      const x1 = Math.min(r.width - 1, x * 2 + 1)
      const a = (y0 * r.width + x0) * 4
      const b = (y0 * r.width + x1) * 4
      const c = (y1 * r.width + x0) * 4
      const d = (y1 * r.width + x1) * 4
      const o = (y * w + x) * 4
      for (let k = 0; k < 4; k++) out[o + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2
    }
  }
  return { width: w, height: h, data: out }
}

export const createRenderer: CreateRenderer = (canvas) => {
  const r = new GLRenderer(canvas)
  const api: Renderer = {
    drawPhoto: (o) => r.drawPhoto(o),
    drawComposition: (o) => r.drawComposition(o),
    renderComposition: (o) => r.renderComposition(o),
    renderDevelopedIris: (p, id, size) => r.renderDevelopedIris(p, id, size),
    dispose: () => r.dispose(),
  }
  return api
}
