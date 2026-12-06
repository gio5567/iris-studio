// Kleine hulpjes rond WebGL2: shaders, textures en framebuffers.

export type GL = WebGL2RenderingContext

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export function rectIntersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.w, b.x + b.w)
  const y1 = Math.min(a.y + a.h, b.y + b.h)
  return { x, y, w: Math.max(0, x1 - x), h: Math.max(0, y1 - y) }
}

export function rectCovers(outer: Rect | null, inner: Rect): boolean {
  return !!outer && outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h
}

export function rectExpand(r: Rect, pad: number, bounds: Rect): Rect {
  return rectIntersect({ x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad }, bounds)
}

export class Program {
  readonly gl: GL
  readonly handle: WebGLProgram
  private locs = new Map<string, WebGLUniformLocation | null>()

  constructor(gl: GL, handle: WebGLProgram) {
    this.gl = gl
    this.handle = handle
  }

  loc(name: string): WebGLUniformLocation | null {
    let l = this.locs.get(name)
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.handle, name)
      this.locs.set(name, l)
    }
    return l
  }

  use(): this {
    this.gl.useProgram(this.handle)
    return this
  }

  f(name: string, a: number, b?: number, c?: number, d?: number): this {
    const gl = this.gl
    const l = this.loc(name)
    if (l === null) return this
    if (b === undefined) gl.uniform1f(l, a)
    else if (c === undefined) gl.uniform2f(l, a, b)
    else if (d === undefined) gl.uniform3f(l, a, b, c)
    else gl.uniform4f(l, a, b, c, d)
    return this
  }

  i(name: string, v: number): this {
    const l = this.loc(name)
    if (l !== null) this.gl.uniform1i(l, v)
    return this
  }

  fv1(name: string, v: Float32Array): this {
    const l = this.loc(name)
    if (l !== null) this.gl.uniform1fv(l, v)
    return this
  }

  fv4(name: string, v: Float32Array): this {
    const l = this.loc(name)
    if (l !== null) this.gl.uniform4fv(l, v)
    return this
  }

  tex(name: string, unit: number, texture: WebGLTexture | null): this {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    const l = this.loc(name)
    if (l !== null) gl.uniform1i(l, unit)
    return this
  }
}

/** Bouwt een shaderprogramma. Geeft null terug (en logt de fout) als het niet lukt. */
export function buildProgram(gl: GL, vsSrc: string, fsSrc: string, label: string): Program | null {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }
  const vs = mk(gl.VERTEX_SHADER, vsSrc)
  const fs = mk(gl.FRAGMENT_SHADER, fsSrc)
  const p = gl.createProgram()!
  gl.attachShader(p, vs)
  gl.attachShader(p, fs)
  gl.linkProgram(p)
  const ok = gl.getProgramParameter(p, gl.LINK_STATUS)
  if (!ok && !gl.isContextLost()) {
    console.error(
      `[render] shader "${label}" kan niet worden gebouwd:\n` +
        (gl.getShaderInfoLog(vs) || '') +
        (gl.getShaderInfoLog(fs) || '') +
        (gl.getProgramInfoLog(p) || ''),
    )
  }
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!ok) {
    gl.deleteProgram(p)
    return null
  }
  return new Program(gl, p)
}

export interface Tex {
  tex: WebGLTexture
  fbo: WebGLFramebuffer | null
  w: number
  h: number
  mips: boolean
}

export interface TexOptions {
  /** Mipmaps reserveren (filter wordt dan trilineair). */
  mips?: boolean
  /** Standaard LINEAR. */
  nearest?: boolean
  repeat?: boolean
  /** Ook een framebuffer maken om erin te kunnen tekenen. Standaard true. */
  target?: boolean
}

export function createTex(gl: GL, w: number, h: number, internalFormat: number, o: TexOptions = {}): Tex {
  const tex = gl.createTexture()!
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  const levels = o.mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1
  gl.texStorage2D(gl.TEXTURE_2D, levels, internalFormat, w, h)
  const mag = o.nearest ? gl.NEAREST : gl.LINEAR
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.mips ? gl.LINEAR_MIPMAP_LINEAR : mag)
  const wrap = o.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
  let fbo: WebGLFramebuffer | null = null
  if (o.target !== false) {
    fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }
  return { tex, fbo, w, h, mips: !!o.mips }
}

export function deleteTex(gl: GL, t: Tex | null | undefined): void {
  if (!t) return
  gl.deleteTexture(t.tex)
  if (t.fbo) gl.deleteFramebuffer(t.fbo)
}

export function genMips(gl: GL, t: Tex): void {
  if (!t.mips) return
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, t.tex)
  gl.generateMipmap(gl.TEXTURE_2D)
}
