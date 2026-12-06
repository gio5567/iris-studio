// Kleine, op zichzelf staande WebGL2-tekenaar voor de effecten. Hij bouwt de
// shader precies zoals het contract in ../types.ts voorschrijft
// (EFFECT_UNIFORMS_GLSL + EFFECT_COMMON_GLSL + glsl) en tekent het effect rond
// een nagemaakte iris. Gebruikt voor de testpagina (./index.html) en voor de
// plaatjes in de effectengalerij; de echte compositor staat in src/render.

import { hexToRgb, srgbToLinear } from '../../../core/geometry'
import { EFFECT_COMMON_GLSL } from '../common'
import { effectParamValues } from '../index'
import { EFFECT_UNIFORMS_GLSL, type EffectDefinition } from '../types'

export interface PreviewOptions {
  strength?: number
  size?: number
  /** '#rrggbb' */
  color?: string
  useIrisColors?: boolean
  seed?: number
  params?: Record<string, number>
  layer?: 'behind' | 'front'
  /** Teken de nagemaakte iris. Standaard true. */
  showIris?: boolean
  /** Halve hoogte van het beeld in irisstralen. Standaard iets meer dan size. */
  view?: number
  /** Kleuren van de nagemaakte iris: 'blueAmber' (standaard), 'green' of 'brown'. */
  palette?: 'blueAmber' | 'green' | 'brown'
}

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`

export function buildEffectFragment(def: EffectDefinition): string {
  return `#version 300 es
precision highp float;
precision highp sampler2D;
${EFFECT_UNIFORMS_GLSL}
${EFFECT_COMMON_GLSL}
${def.glsl}
uniform vec2 h_resolution;
uniform float h_view;
uniform float h_front;
uniform float h_showIris;
out vec4 h_out;

vec3 h_toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// Een nagemaakte iris: vezels vanuit de pupil, kleur per hoek uit u_irisRing.
vec4 h_iris(vec2 p) {
  float r = length(p);
  float a = atan(p.y, p.x);
  vec2 d = vec2(cos(a), sin(a));
  float fib = vnoise(d * 22.0 + 3.0) * 0.6 + vnoise(d * 60.0 + r * 2.0) * 0.4;
  float rr = (r - u_pupilRadius) / (1.0 - u_pupilRadius);
  vec3 c = texture(u_irisRing, vec2(fract(a / 6.28318530718 + 0.5), 0.5)).rgb;
  vec3 col = c * (0.5 + 1.6 * fib) * (0.55 + 0.9 * smoothstep(0.0, 0.5, rr));
  col = mix(col, c * 2.2 + 0.06, 0.5 * exp(-pow((rr - 0.22) / 0.12, 2.0)) * fib);
  col *= 1.0 - 0.75 * smoothstep(0.82, 1.0, r);
  col *= smoothstep(u_pupilRadius - 0.01, u_pupilRadius + 0.03, r);
  return vec4(col, 1.0 - smoothstep(0.97, 1.0, r));
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * h_resolution) / (0.5 * min(h_resolution.x, h_resolution.y)) * h_view;
  p.y = -p.y;
  vec4 fx = effect(p);
  vec3 light = clamp(fx.rgb, 0.0, 1.0);
  vec4 iris = h_iris(p) * h_showIris;
  vec3 col = vec3(0.0);
  if (h_front < 0.5) {
    col = light;                                   // scherm-menging op zwart
    col = mix(col, iris.rgb, iris.a);
  } else {
    col = iris.rgb * iris.a;
    col = 1.0 - (1.0 - col) * (1.0 - light);
  }
  h_out = vec4(h_toSrgb(col), 1.0);
}
`
}

const PALETTES: Record<NonNullable<PreviewOptions['palette']>, [number, number, number][]> = {
  // sRGB-kleuren rond de iris; ze worden vloeiend in elkaar overgezet.
  blueAmber: [[0.16, 0.36, 0.62], [0.2, 0.44, 0.66], [0.62, 0.42, 0.14], [0.7, 0.46, 0.12], [0.3, 0.42, 0.5]],
  green: [[0.3, 0.45, 0.25], [0.42, 0.5, 0.2], [0.55, 0.45, 0.18], [0.28, 0.42, 0.3]],
  brown: [[0.4, 0.24, 0.12], [0.5, 0.3, 0.12], [0.34, 0.2, 0.1], [0.46, 0.3, 0.16]],
}

/** 256 x 1 lineaire kleuren per hoek, zoals de compositor ze uit een echte iris haalt. */
export function makeIrisRing(palette: NonNullable<PreviewOptions['palette']> = 'blueAmber'): { ring: Float32Array; avg: [number, number, number] } {
  const stops = PALETTES[palette]
  const ring = new Float32Array(256 * 4)
  const avg: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < 256; i++) {
    const f = (i / 256) * stops.length
    const i0 = Math.floor(f) % stops.length
    const i1 = (i0 + 1) % stops.length
    let k = f - Math.floor(f)
    k = k * k * (3 - 2 * k)
    for (let ch = 0; ch < 3; ch++) {
      const v = srgbToLinear(stops[i0][ch] * (1 - k) + stops[i1][ch] * k) * 0.5
      ring[i * 4 + ch] = v
      avg[ch] += v / 256
    }
    ring[i * 4 + 3] = 1
  }
  return { ring, avg }
}

interface Compiled {
  program: WebGLProgram
  uniforms: Map<string, WebGLUniformLocation | null>
}

export interface CompileResult {
  ok: boolean
  log: string
}

/** Tekent effecten op een eigen canvas. */
export class EffectPreview {
  readonly gl: WebGL2RenderingContext
  private programs = new Map<string, Compiled>()
  private ringTex: WebGLTexture
  private ringPalette = ''
  private avg: [number, number, number] = [0, 0, 0]
  private vao: WebGLVertexArrayObject
  readonly canvas: HTMLCanvasElement | OffscreenCanvas

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('WebGL2 is niet beschikbaar')
    this.gl = gl
    this.vao = gl.createVertexArray()!
    gl.bindVertexArray(this.vao)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.ringTex = gl.createTexture()!
  }

  private setRing(palette: NonNullable<PreviewOptions['palette']>) {
    if (this.ringPalette === palette) return
    const gl = this.gl
    const { ring, avg } = makeIrisRing(palette)
    this.avg = avg
    gl.bindTexture(gl.TEXTURE_2D, this.ringTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 1, 0, gl.RGBA, gl.FLOAT, ring)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.ringPalette = palette
  }

  /** Vertaal de shader van een effect. Geeft de foutmelding van de videokaart terug als het mislukt. */
  compile(def: EffectDefinition): CompileResult {
    const gl = this.gl
    if (this.programs.has(def.kind)) return { ok: true, log: '' }
    const make = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      return s
    }
    const vs = make(gl.VERTEX_SHADER, VERT)
    const fs = make(gl.FRAGMENT_SHADER, buildEffectFragment(def))
    const program = gl.createProgram()!
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.bindAttribLocation(program, 0, 'a_pos')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = [gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs), gl.getProgramInfoLog(program)].filter(Boolean).join('\n')
      gl.deleteProgram(program)
      return { ok: false, log }
    }
    const log = gl.getShaderInfoLog(fs) ?? ''
    this.programs.set(def.kind, { program, uniforms: new Map() })
    return { ok: true, log }
  }

  /** Teken een effect op de hele canvas (canvas.width x canvas.height). */
  draw(def: EffectDefinition, opts: PreviewOptions = {}): CompileResult {
    const gl = this.gl
    const res = this.compile(def)
    if (!res.ok) return res
    const c = this.programs.get(def.kind)!
    const loc = (name: string) => {
      if (!c.uniforms.has(name)) c.uniforms.set(name, gl.getUniformLocation(c.program, name))
      return c.uniforms.get(name)!
    }
    const size = opts.size ?? def.defaults.size
    this.setRing(opts.palette ?? 'blueAmber')
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.useProgram(c.program)
    gl.bindVertexArray(this.vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.ringTex)
    gl.uniform1i(loc('u_irisRing'), 0)
    gl.uniform1f(loc('u_strength'), opts.strength ?? def.defaults.strength)
    gl.uniform1f(loc('u_size'), size)
    const [r, g, b] = hexToRgb(opts.color ?? def.defaults.color)
    gl.uniform3f(loc('u_color'), srgbToLinear(r), srgbToLinear(g), srgbToLinear(b))
    gl.uniform1f(loc('u_useIrisColors'), (opts.useIrisColors ?? def.defaults.useIrisColors) ? 1 : 0)
    gl.uniform1f(loc('u_seed'), opts.seed ?? 1)
    gl.uniform1fv(loc('u_params[0]'), new Float32Array(effectParamValues(def, opts.params)))
    gl.uniform3f(loc('u_irisAvg'), this.avg[0], this.avg[1], this.avg[2])
    gl.uniform1f(loc('u_pupilRadius'), 0.3)
    gl.uniform2f(loc('h_resolution'), this.canvas.width, this.canvas.height)
    gl.uniform1f(loc('h_view'), opts.view ?? size * 1.08)
    gl.uniform1f(loc('h_front'), (opts.layer ?? def.defaults.layer) === 'front' ? 1 : 0)
    gl.uniform1f(loc('h_showIris'), opts.showIris === false ? 0 : 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return res
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
