// Alle GLSL van de weergave (behalve de effecten zelf).
//
// Afspraken:
// - Elke texture en elke framebuffer heeft rij 0 als BOVENSTE beeldrij. Alleen
//   bij het tekenen naar het zichtbare canvas wordt y omgedraaid.
// - Kleuren in textures zijn lineair licht; pas bij uitvoer wordt sRGB gemaakt.
// - De ontwikkelde iris en de compositielagen zijn voorvermenigvuldigd (premultiplied).

import { DEVELOPED_MARGIN } from '../core/types'
import { EVEN_SPAN, TONE_KNEE, TONE_PIVOT, VIBRANCE_GAIN, VIBRANCE_KNEE } from './develop'

/** Een driehoek die het hele doel bedekt; geen vertexbuffers nodig. */
export const VS_FULL = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`

const COLOR = `
vec3 rc_toLinear(vec3 c) {
  c = max(c, 0.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 rc_toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float rc_luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`

/** De uitsnede: irisrand, pupil en masker. Posities in fotopixels. */
const CUTOUT = `
uniform vec4 uIris;       // cx, cy, rx, ry
uniform vec2 uIrisRot;    // cos, sin
uniform vec4 uPupil;
uniform vec2 uPupilRot;
uniform float uFeather;
uniform float uPupilFeather;
uniform float uPupilFill;   // 1 = pupil blijft dekkend, 0 = pupil wordt een gat
uniform float uPupilBlack;  // 0..1: hoe zwart de pupil wordt
uniform sampler2D uMask;
uniform vec2 uInvPhoto;

float rc_ell(vec4 e, vec2 cs, vec2 p) {
  vec2 d = p - e.xy;
  return length(vec2(d.x * cs.x + d.y * cs.y, -d.x * cs.y + d.y * cs.x) / e.zw);
}
// x = dekking binnen de irisrand, y = 0 in de pupil en 1 daarbuiten, z = 1 - masker
vec3 rc_cut(vec2 p) {
  float di = rc_ell(uIris, uIrisRot, p);
  float fi = max(uFeather, fwidth(di) * 1.5);
  float ai = 1.0 - smoothstep(1.0 - fi, 1.0, di);
  float dp = rc_ell(uPupil, uPupilRot, p);
  float fp = max(uPupilFeather, fwidth(dp) * 1.5);
  float hole = smoothstep(1.0, 1.0 + fp, dp);
  float m = texture(uMask, p * uInvPhoto).r;
  return vec3(ai, hole, 1.0 - m);
}
// De buitenrand van de uitgesneden iris: een natuurlijke donkere limbusring.
// De kleur loopt naar zwart toe VOORDAT de dekking afneemt, en verliest daarbij
// zijn kleur. Zo blijft er geen lichte of rozige rand (oogwit, huid) over en
// loopt de iris schoon uit in zwart, ook als de cirkel iets te ruim staat.
vec3 rc_limbus(vec3 lin, vec2 p) {
  float di = rc_ell(uIris, uIrisRot, p);
  float fi = max(uFeather, fwidth(di) * 1.5);
  float t = smoothstep(1.0 - (0.08 + 2.0 * fi), 1.0 - fi, di);
  float l = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  return mix(lin, vec3(l), 0.75 * t) * pow(1.0 - t, 1.6);
}
`

// ---------------------------------------------------------------------------
// Ontwikkelen
// ---------------------------------------------------------------------------

/** Herstelstukje (sRGB-loos: de texture is al lineair) over de foto leggen. */
export const FS_PATCH = `${HEAD}
uniform sampler2D uSrc;
uniform vec4 uRect; // x, y, w, h in doelpixels
out vec4 o;
void main() {
  vec2 uv = (gl_FragCoord.xy - uRect.xy) / uRect.zw;
  o = texture(uSrc, uv);
}`

// --- Ruis verminderen -------------------------------------------------------
// Irisvezels zijn lange, dunne lijnen. Daarom wordt eerst per plek de richting
// van de vezels bepaald (structuurtensor) en wordt de ruis vooral LANGS de
// vezels weggemiddeld, niet dwars erop. Dat geeft een rustige "gids" waarmee
// daarna een bilateraal filter beslist welke buurpixels bij elkaar horen.

const DN_W = `const vec3 W = vec3(0.299, 0.587, 0.114);`

/** Stap 1 (halve resolutie): producten van de helderheidsverschillen. */
export const FS_TENSOR = `${HEAD}
${DN_W}
uniform sampler2D uSrc;
uniform vec2 uInvSize;
out vec4 o;
float Y(vec2 uv) { return dot(sqrt(max(textureLod(uSrc, uv, 1.0).rgb, 0.0)), W); }
void main() {
  vec2 uv = gl_FragCoord.xy * uInvSize;
  vec2 d = uInvSize;
  float a = Y(uv + vec2(-d.x, -d.y)), b = Y(uv + vec2(0.0, -d.y)), c = Y(uv + vec2(d.x, -d.y));
  float e = Y(uv + vec2(-d.x, 0.0)), f = Y(uv + vec2(d.x, 0.0));
  float g = Y(uv + vec2(-d.x, d.y)), h = Y(uv + vec2(0.0, d.y)), i = Y(uv + vec2(d.x, d.y));
  float gx = ((c + 2.0 * f + i) - (a + 2.0 * e + g)) * 0.125;
  float gy = ((g + 2.0 * h + i) - (a + 2.0 * b + c)) * 0.125;
  // Geschaald zodat kleine waarden binnen het bereik van een half-float blijven.
  o = vec4(gx * gx, gy * gy, gx * gy, 1.0) * 1024.0;
}`

/** Stap 2: de gids. r = helderheid, gemiddeld langs de vezelrichting; g = hoe duidelijk die richting is. */
export const FS_DENOISE_GUIDE = `${HEAD}
${DN_W}
uniform sampler2D uSrc;
uniform sampler2D uTensor;
uniform vec2 uInvSize;
uniform float uInvRange;
uniform float uCohLo;
uniform float uCohHi;
out vec4 o;
float Y(vec2 uv) { return dot(sqrt(max(textureLod(uSrc, uv, 0.0).rgb, 0.0)), W); }
void main() {
  vec2 uv = gl_FragCoord.xy * uInvSize;
  vec3 t = texture(uTensor, uv).xyz;
  float tr = t.x + t.y;
  float df = t.x - t.y;
  float root = sqrt(df * df + 4.0 * t.z * t.z);
  float coh = root / (tr + 1e-5);
  vec2 g = vec2(0.5 * (df + root), t.z);
  if (dot(g, g) < 1e-12) g = vec2(t.z, 0.5 * (root - df));
  g = dot(g, g) < 1e-12 ? vec2(1.0, 0.0) : normalize(g);
  vec2 along = vec2(-g.y, g.x) * uInvSize;
  float y0 = Y(uv);
  float ref = (Y(uv - along) + y0 + Y(uv + along)) / 3.0;
  float s = 0.0, w = 0.0;
  for (int k = -6; k <= 6; k++) {
    float y = Y(uv + along * float(k));
    float d = y - ref;
    float wk = exp(-float(k * k) / 18.0 - d * d * uInvRange);
    s += wk * y;
    w += wk;
  }
  float ydir = s / w;
  // Waar geen duidelijke richting is: een kleine gewone vervaging.
  float iso = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float wi = (i == 0 ? 2.0 : 1.0) * (j == 0 ? 2.0 : 1.0) / 16.0;
      iso += wi * Y(uv + vec2(float(i), float(j)) * 1.4 * uInvSize);
    }
  }
  float c = smoothstep(uCohLo, uCohHi, coh);
  o = vec4(mix(iso, ydir, c), c, 0.0, 1.0);
}`

/**
 * Stap 3: bilateraal filter op de foto zelf, gestuurd door de gids. Kleurruis
 * wordt breed weggemiddeld (dat kost geen detail); helderheid alleen tussen
 * pixels die volgens de gids bij elkaar horen, zodat vezels scherp blijven.
 */
export const FS_DENOISE = `${HEAD}
${DN_W}
uniform sampler2D uSrc;
uniform sampler2D uGuide;
uniform float uInvRangeL;  // 1 / (2 sigma^2) voor helderheid
uniform float uInvSpaceL;
uniform float uInvRangeC;
uniform float uInvChroma;
uniform float uAmountL;
uniform float uAmountC;
out vec4 o;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  ivec2 mx = textureSize(uSrc, 0) - 1;
  vec4 c0 = texelFetch(uSrc, ip, 0);
  vec3 e0 = sqrt(max(c0.rgb, 0.0));
  float y0 = dot(e0, W);
  vec2 ch0 = vec2(e0.r - y0, e0.b - y0);
  float g0 = texelFetch(uGuide, ip, 0).r;
  float sy = 0.0, wy = 0.0, wc = 0.0;
  vec2 sc = vec2(0.0);
  for (int dy = -3; dy <= 3; dy++) {
    for (int dx = -3; dx <= 3; dx++) {
      ivec2 q = clamp(ip + ivec2(dx, dy), ivec2(0), mx);
      vec3 e = sqrt(max(texelFetch(uSrc, q, 0).rgb, 0.0));
      float y = dot(e, W);
      float d = texelFetch(uGuide, q, 0).r - g0;
      float r2 = float(dx * dx + dy * dy);
      float wl = exp(-r2 * uInvSpaceL - d * d * uInvRangeL);
      sy += y * wl;
      wy += wl;
      vec2 ch = vec2(e.r - y, e.b - y);
      vec2 dc = ch - ch0;
      float w2 = exp(-r2 * 0.06 - d * d * uInvRangeC - dot(dc, dc) * uInvChroma);
      sc += ch * w2;
      wc += w2;
    }
  }
  float y = mix(y0, sy / max(wy, 1e-6), uAmountL);
  vec2 ch = mix(ch0, sc / max(wc, 1e-6), uAmountC);
  vec3 e;
  e.r = ch.x + y;
  e.b = ch.y + y;
  e.g = (y - W.r * e.r - W.b * e.b) / W.g;
  e = max(e, 0.0);
  o = vec4(e * e, c0.a);
}`

/** Gaussische vervaging van wortel-helderheid, voor verscherpen. Eerst horizontaal (uFirst = 1), dan verticaal. */
export const FS_SHARP_BLUR = `${HEAD}
uniform sampler2D uSrc;
uniform ivec2 uDir;
uniform float uSigma;
uniform float uFirst;
out vec4 o;
float val(ivec2 p) {
  vec4 t = texelFetch(uSrc, p, 0);
  return uFirst > 0.5 ? sqrt(max(rc_luma(t.rgb), 0.0)) : t.r;
}
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  ivec2 mx = textureSize(uSrc, 0) - 1;
  float inv = 1.0 / (2.0 * uSigma * uSigma);
  int n = int(ceil(uSigma * 3.0));
  float s = 0.0, w = 0.0;
  for (int i = -12; i <= 12; i++) {
    if (i < -n || i > n) continue;
    float g = exp(-float(i * i) * inv);
    s += g * val(clamp(ip + uDir * i, ivec2(0), mx));
    w += g;
  }
  o = vec4(s / w, 0.0, 0.0, 1.0);
}`.replace('out vec4 o;', `out vec4 o;\n${COLOR}`)

/** Verkleinen naar wortel-helderheid (de texture heeft mipmaps, dus dit middelt netjes). */
export const FS_LUMA_DOWN = `${HEAD}
${COLOR}
uniform sampler2D uSrc;
uniform vec2 uInvSize;
out vec4 o;
void main() {
  vec3 c = texture(uSrc, gl_FragCoord.xy * uInvSize).rgb;
  o = vec4(sqrt(max(rc_luma(c), 0.0)), 0.0, 0.0, 1.0);
}`

/**
 * Randbewarende vervaging in een richting (twee keer toepassen). Geeft de
 * "ondergrond" voor Structuur: grote vlakken, maar harde randen (pupil,
 * irisrand, reflecties) blijven staan, zodat er geen lichtkransen ontstaan.
 */
export const FS_BILATERAL = `${HEAD}
uniform sampler2D uSrc;
uniform vec2 uInvSize;
uniform vec2 uStep;       // stap in texels
uniform float uInvRange;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy * uInvSize;
  float c0 = texture(uSrc, uv).r;
  float s = 0.0, w = 0.0;
  for (int i = -10; i <= 10; i++) {
    float v = texture(uSrc, uv + uStep * uInvSize * float(i)).r;
    float d = v - c0;
    float g = exp(-float(i * i) / 32.0 - d * d * uInvRange);
    s += g * v;
    w += g;
  }
  o = vec4(s / w, 0.0, 0.0, 1.0);
}`

/**
 * Alle regelaars voor licht, kleur en detail. In: lineair, uit: lineair 0..1.
 *
 * Volgorde: licht gelijkmaken en belichting -> lichte/donkere delen ->
 * structuur en verscherpen (alleen op helderheid) -> toonkromme (zachte
 * schouder, contrast) -> kleur (Oklab).
 */
export const FS_DEVELOP = `${HEAD}
${COLOR}
uniform sampler2D uSrc;    // foto (eventueel ontruist)
uniform sampler2D uBlur;   // wortel-helderheid, gaussisch vervaagd (verscherpen)
uniform sampler2D uBase;   // wortel-helderheid, randbewarend vervaagd (structuur)
uniform sampler2D uEven;   // lichtverloop over de iris: versterking in stops bij sterkte 1
uniform vec4 uEvenIris;    // cx, cy, rx, ry van de iris in fotopixels
uniform vec2 uEvenRot;     // cos, sin
uniform float uEvenAmount; // 0..1
uniform float uUseBlur;
uniform vec2 uInvSize;
uniform vec3 uWb;
uniform float uGain;
uniform float uContrastK;
uniform float uHighlights;
uniform float uShadows;
uniform float uSaturation;
uniform float uVibrance;
uniform float uClarity;
uniform float uSharpen;
out vec4 o;

vec3 rc_toOklab(vec3 c) {
  vec3 lms = pow(max(mat3(0.4122214708, 0.2119034982, 0.0883024619,
                          0.5363325363, 0.6806995451, 0.2817188376,
                          0.0514459929, 0.1073969566, 0.6299787005) * c, 0.0), vec3(1.0 / 3.0));
  return mat3(0.2104542553, 1.9779984951, 0.0259040371,
              0.7936177850, -2.4285922050, 0.7827717662,
              -0.0040720468, 0.4505937099, -0.8086757660) * lms;
}
vec3 rc_fromOklab(vec3 lab) {
  vec3 lms = mat3(1.0, 1.0, 1.0,
                  0.3963377774, -0.1055613458, -0.0894841775,
                  0.2158037573, -0.0638541728, -1.2914855480) * lab;
  lms = lms * lms * lms;
  return mat3(4.0767416621, -1.2684380046, -0.0041960863,
              -3.3077115913, 2.6097574011, -0.7034186147,
              0.2309699292, -0.3413193965, 1.7076147010) * lms;
}
// Toonkromme op helderheid; gelijk aan toneCurve in develop.ts.
float rc_tone(float y) {
  const float knee = ${TONE_KNEE.toFixed(3)};
  const float pv = ${TONE_PIVOT.toFixed(3)};
  // Zachte schouder: fel licht loopt naar wit toe in plaats van hard af te kappen.
  if (y > knee) y = knee + (1.0 - knee) * (1.0 - exp(-(y - knee) / (1.0 - knee)));
  float e = pow(max(y, 0.0), 1.0 / 2.2);
  e = e < pv ? pv * pow(e / pv, uContrastK) : 1.0 - (1.0 - pv) * pow((1.0 - e) / (1.0 - pv), uContrastK);
  return pow(e, 2.2);
}
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uSrc, ip, 0);
  vec3 c = max(s.rgb, 0.0);
  float sq = sqrt(rc_luma(c));
  float baseSq = texture(uBase, gl_FragCoord.xy * uInvSize).r;
  float blurSq = uUseBlur > 0.5 ? texelFetch(uBlur, ip, 0).r : sq;

  // Licht gelijkmaken: het grove lichtverloop over de iris wegdelen.
  float gain = uGain;
  float lifted = 0.0;
  if (uEvenAmount > 0.0) {
    vec2 d = gl_FragCoord.xy - uEvenIris.xy;
    vec2 l = vec2(d.x * uEvenRot.x + d.y * uEvenRot.y, -d.x * uEvenRot.y + d.y * uEvenRot.x) / uEvenIris.zw;
    float ev0 = texture(uEven, l / ${(2 * EVEN_SPAN).toFixed(3)} + 0.5).r;
    lifted = uEvenAmount * ev0 * (1.0 - smoothstep(1.02, 1.3, length(l)));
    gain *= exp2(lifted);
  }

  // Witbalans en belichting.
  c *= uWb * gain;

  // Lichte en donkere delen: sterkte hangt af van de helderheid van de omgeving,
  // zodat fijne details hun contrast houden.
  float env = sqrt(clamp(baseSq * baseSq * gain, 0.0, 1.0));
  float ws = pow(1.0 - smoothstep(0.0, 0.62, env), 1.5) * smoothstep(0.0, 0.06, env);
  float wh = smoothstep(0.38, 1.0, env);
  float ev = uShadows * 1.6 * ws + uHighlights * 1.3 * wh;

  // Structuur en verscherpen, als verhouding van helderheden zodat het los
  // staat van de belichting en de kleur niet verschuift.
  // - Structuur werkt op alles wat grover is dan een paar pixels (vezels,
  //   holtes): het vergelijkt de licht vervaagde foto met de ondergrond. Ruis
  //   van een pixel breed doet dus niet mee en wordt niet versterkt.
  // - Verscherpen werkt op het fijnste detail. Heel kleine verschillen (ruis)
  //   blijven liggen, en in vlakke stukken zonder tekening gebeurt minder.
  const float eps = 0.02;
  float dC = log2((blurSq + eps) / (baseSq + eps));
  float act = smoothstep(0.02, 0.12, abs(dC));
  dC = dC / (1.0 + abs(dC) * 1.2);
  float mid = smoothstep(0.03, 0.2, sq) * (1.0 - smoothstep(0.8, 1.0, sq));
  float kC = uClarity > 0.0 ? uClarity * 1.25 : uClarity * 0.8;
  float dS = log2((sq + eps) / (blurSq + eps));
  dS *= smoothstep(0.004, 0.035, abs(dS)) * mix(0.35, 1.0, act);
  dS = dS / (1.0 + abs(dS) * 2.0);
  ev += 2.0 * (kC * dC * mid + uSharpen * dS);
  c *= exp2(clamp(ev, -4.0, 4.0));

  // Toonkromme op de helderheid; de kleur schaalt mee. Wat daardoor buiten
  // bereik valt, verbleekt naar wit in plaats van per kanaal af te kappen.
  float y0 = rc_luma(c);
  float y1 = rc_tone(y0);
  c *= y1 / max(y0, 1e-6);
  float mxc = max(max(c.r, c.g), c.b);
  if (mxc > 1.0) c = y1 + (c - y1) * ((1.0 - y1) / max(mxc - y1, 1e-6));

  // Verzadiging en levendigheid in Oklab: de tint blijft gelijk. Levendigheid
  // versterkt vooral fletse kleuren, en niet in het donker (daar zit kleurruis).
  if (uSaturation != 0.0 || uVibrance != 0.0) {
    vec3 lab = rc_toOklab(c);
    float ch = length(lab.yz);
    float w = 1.0 / (1.0 + (ch / ${VIBRANCE_KNEE.toFixed(3)}) * (ch / ${VIBRANCE_KNEE.toFixed(3)}));
    float fv = uVibrance >= 0.0 ? 1.0 + ${VIBRANCE_GAIN.toFixed(2)} * uVibrance * w * smoothstep(0.08, 0.4, lab.x) * (1.0 - 0.8 * smoothstep(0.4, 1.3, lifted)) : 1.0 + uVibrance * w;
    float f = max((1.0 + uSaturation) * fv, 0.0);
    // Boven een flinke kleurkracht steeds minder erbij, zodat niets gaat "gloeien".
    float ch2 = ch * f;
    if (ch2 > 0.16 && f > 1.0) ch2 = max(ch, 0.16 + 0.12 * (1.0 - exp(-(ch2 - 0.16) / 0.12)));
    lab.yz *= ch > 1e-6 ? ch2 / ch : 0.0;
    vec3 grey = vec3(lab.x * lab.x * lab.x);
    vec3 r = rc_fromOklab(lab);
    float mn = min(min(r.r, r.g), r.b);
    float mx = max(max(r.r, r.g), r.b);
    float t = 1.0;
    if (mn < 0.0) t = min(t, grey.r / max(grey.r - mn, 1e-6));
    if (mx > 1.0) t = min(t, (1.0 - grey.r) / max(mx - grey.r, 1e-6));
    c = grey + (r - grey) * clamp(t, 0.0, 1.0);
  }
  o = vec4(clamp(c, 0.0, 1.0), s.a);
}`

// ---------------------------------------------------------------------------
// Masker
// ---------------------------------------------------------------------------

export const FS_COPY = `${HEAD}
uniform sampler2D uSrc;
uniform vec2 uInvSize;
uniform float uPremultiply;
uniform float uRedOnly;
out vec4 o;
void main() {
  vec4 t = texture(uSrc, gl_FragCoord.xy * uInvSize);
  if (uPremultiply > 0.5) t.rgb *= t.a;
  if (uRedOnly > 0.5) t = vec4(t.r, 0.0, 0.0, 1.0);
  o = t;
}`

export const VS_STROKE = `#version 300 es
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aSeg;
uniform vec2 uInvPhoto;
out vec2 vPos;
out vec4 vSeg;
void main() {
  vPos = aPos;
  vSeg = aSeg;
  gl_Position = vec4(aPos * uInvPhoto * 2.0 - 1.0, 0.0, 1.0);
}`

export const FS_STROKE = `${HEAD}
in vec2 vPos;
in vec4 vSeg;
uniform float uRadius;
uniform float uInner;
uniform float uErase;
out vec4 o;
void main() {
  vec2 pa = vPos - vSeg.xy;
  vec2 ba = vSeg.zw - vSeg.xy;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float d = length(pa - ba * h);
  float cov = 1.0 - smoothstep(uInner, uRadius, d);
  o = vec4(uErase > 0.5 ? 1.0 - cov : cov);
}`

// ---------------------------------------------------------------------------
// Foto tonen
// ---------------------------------------------------------------------------

export const FS_PHOTO = `${HEAD}
${COLOR}
${CUTOUT}
uniform sampler2D uTex;
uniform float uCanvasH;
uniform vec2 uT;
uniform float uScale;
uniform int uMode;      // 0 = hele foto, 1 = rode waas, 2 = uitgesneden
uniform vec3 uBg;       // lineair
uniform vec3 uCutBg;
out vec4 o;
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y);
  vec2 p = (fc - uT) / uScale;
  vec2 uv = p * uInvPhoto;
  vec3 lin = texture(uTex, uv).rgb;
  vec3 cut = rc_cut(p);
  bool inside = uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0;
  lin = mix(lin, vec3(0.0), uPupilBlack * (1.0 - cut.y));
  vec3 res;
  if (uMode == 2) {
    float a = inside ? cut.x * mix(cut.y, 1.0, uPupilFill) * cut.z : 0.0;
    res = mix(uCutBg, rc_limbus(lin, p), a);
  } else if (!inside) {
    res = uBg;
  } else if (uMode == 1) {
    float hidden = 1.0 - cut.x * cut.y * cut.z;
    res = mix(lin, vec3(0.78, 0.02, 0.02) + lin * 0.25, 0.5 * hidden);
  } else {
    res = lin;
  }
  o = vec4(rc_toSrgb(res), 1.0);
}`

/** De iris rechtgezet tot een cirkel in een vierkant, met uitsnede. */
export const FS_DEVELOPED = `${HEAD}
${COLOR}
${CUTOUT}
uniform sampler2D uTex;
uniform vec2 uOrigin;
uniform float uSize;
uniform float uEncode;  // 1 = sRGB, niet voorvermenigvuldigd (voor uitlezen)
out vec4 o;
void main() {
  vec2 q = ((gl_FragCoord.xy + uOrigin) / uSize - 0.5) * ${(2 * DEVELOPED_MARGIN).toFixed(4)};
  // Oprekken langs de assen van de ellips, zonder het beeld te draaien.
  vec2 cs = uIrisRot;
  vec2 l = vec2(q.x * cs.x + q.y * cs.y, -q.x * cs.y + q.y * cs.x) * uIris.zw;
  vec2 p = uIris.xy + vec2(l.x * cs.x - l.y * cs.y, l.x * cs.y + l.y * cs.x);
  vec2 uv = p * uInvPhoto;
  vec4 t = texture(uTex, uv);
  vec3 cut = rc_cut(p);
  vec3 lin = clamp(mix(t.rgb, vec3(0.0), uPupilBlack * (1.0 - cut.y)), 0.0, 1.0);
  lin = rc_limbus(lin, p);
  float a = cut.x * mix(cut.y, 1.0, uPupilFill) * cut.z * t.a;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) a = 0.0;
  o = uEncode > 0.5 ? vec4(rc_toSrgb(lin), a) : vec4(lin * a, a);
}`

/** Gemiddelde iriskleur per hoek (256 x 1). */
export const FS_RING = `${HEAD}
uniform sampler2D uTex;
uniform float uLod;
uniform float uPupilR;
out vec4 o;
void main() {
  float ang = (gl_FragCoord.x / 256.0 - 0.5) * 6.28318530718;
  vec2 dir = vec2(cos(ang), sin(ang));
  // De buitenste helft van de iris bepaalt de kleur van het licht; de zone
  // rond de pupil (vaak anders gekleurd) en de donkere limbusring doen niet mee.
  float r0 = clamp(max(uPupilR + 0.1, 0.5), 0.2, 0.75);
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 24; i++) {
    float r = mix(r0, 0.84, (float(i) + 0.5) / 24.0);
    acc += textureLod(uTex, dir * r / ${(2 * DEVELOPED_MARGIN).toFixed(4)} + 0.5, uLod);
  }
  o = vec4(acc.rgb / max(acc.a, 1e-4), acc.a / 24.0);
}`

// ---------------------------------------------------------------------------
// Compositie
// ---------------------------------------------------------------------------

/** Gaussische vervaging in een richting (sigma in texels, hoogstens 4). */
export const FS_GAUSS = `${HEAD}
uniform sampler2D uSrc;
uniform vec2 uInvSize;
uniform vec2 uDir;
uniform float uSigma;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy * uInvSize;
  float inv = 1.0 / (2.0 * uSigma * uSigma);
  vec4 s = vec4(0.0);
  float w = 0.0;
  for (int i = -12; i <= 12; i++) {
    float g = exp(-float(i * i) * inv);
    s += g * texture(uSrc, uv + uDir * uInvSize * float(i));
    w += g;
  }
  o = s / w;
}`

const COMP_COORDS = `
uniform vec2 uC_origin;
uniform vec2 uC_pxToScene;
vec2 cmp_scene() { return (gl_FragCoord.xy + uC_origin) * uC_pxToScene; }
`

export const FS_BACKGROUND = `${HEAD}
${COLOR}
${COMP_COORDS}
uniform int uKind;          // 0 kleur, 1 verloop, 2 afbeelding
uniform vec3 uColor;        // lineair
uniform vec2 uScene;
uniform int uGradType;      // 0 lineair, 1 rond
uniform vec2 uGradDir;
uniform int uStopCount;
uniform vec4 uStops[8];     // rgb (sRGB-gecodeerd), positie
uniform sampler2D uImg;
uniform vec4 uImgRect;      // x, y, w, h in scene-eenheden
uniform float uDim;
out vec4 o;
void main() {
  vec2 sc = cmp_scene();
  vec3 res = uColor;
  if (uKind == 1) {
    vec2 d = sc - uScene * 0.5;
    float t = uGradType == 0
      ? dot(d, uGradDir) / (abs(uScene.x * uGradDir.x) + abs(uScene.y * uGradDir.y)) + 0.5
      : length(d) / (0.5 * length(uScene));
    vec3 col = uStops[0].rgb;
    for (int i = 1; i < 8; i++) {
      if (i >= uStopCount) break;
      float f = clamp((t - uStops[i - 1].a) / max(uStops[i].a - uStops[i - 1].a, 1e-5), 0.0, 1.0);
      col = mix(col, uStops[i].rgb, f);
    }
    res = rc_toLinear(col);
  } else if (uKind == 2) {
    vec2 uv = (sc - uImgRect.xy) / uImgRect.zw;
    vec4 t = texture(uImg, uv);
    if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) res = mix(res, t.rgb * (1.0 - uDim), t.a);
  }
  o = vec4(res, 1.0);
}`

const COMP_BLEND = `
${COMP_COORDS}
uniform sampler2D uC_dst;
uniform float uC_opacity;
uniform int uC_blend;
vec3 cmp_enc(vec3 c) { return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)); }
vec3 cmp_blend(vec3 d, vec4 s, int mode) {
  float a = clamp(s.a, 0.0, 1.0);
  vec3 su = s.a > 1e-5 ? s.rgb / s.a : vec3(0.0);
  if (mode == 1) {                                                    // screen
    // Kleurvast: de helderheid stapelt zoals bij "screen" (nooit boven wit),
    // maar de kleur is die van het opgetelde licht. Per kanaal gerekend zou
    // elk fel licht naar hetzelfde vlakke wit of geel toe kruipen.
    vec3 dc = clamp(d, 0.0, 1.0);
    vec3 sc = min(s.rgb, 1.0);
    vec3 sum = dc + sc;
    float md = max(max(dc.r, dc.g), dc.b);
    float ms = max(max(sc.r, sc.g), sc.b);
    float mt = max(max(sum.r, sum.g), sum.b);
    vec3 keep = sum * min(1.0, (md + ms - md * ms) / max(mt, 1e-5));
    vec3 plain = dc + sc - dc * sc;
    return max(d, mix(plain, keep, 0.85));
  }
  if (mode == 2) return d + s.rgb;                                    // add
  if (mode == 3) return d * (1.0 - a) + d * min(s.rgb, a);            // multiply
  if (mode == 4) {                                                    // overlay
    vec3 e = cmp_enc(d);
    vec3 f = cmp_enc(su);
    vec3 r = mix(2.0 * e * f, 1.0 - 2.0 * (1.0 - e) * (1.0 - f), step(0.5, e));
    return mix(d, pow(r, vec3(2.2)), a);
  }
  if (mode == 5) return mix(d, max(d, su), a);                        // lighten
  return d * (1.0 - a) + s.rgb;                                       // normal
}
`

const COMP_MAIN = `
out vec4 cmp_out;
void main() {
  vec3 d = texelFetch(uC_dst, ivec2(gl_FragCoord.xy), 0).rgb;
  vec4 s = cmp_layer(cmp_scene());
  if (any(isnan(s)) || any(isinf(s))) s = vec4(0.0);
  s = max(s, 0.0) * uC_opacity;
  cmp_out = vec4(cmp_blend(d, s, uC_blend), 1.0);
}`

const COMP_LOCAL = `
uniform vec2 uC_center;
uniform float uC_radius;
uniform vec2 uC_rot;   // cos, sin
vec2 cmp_local(vec2 sc) {
  vec2 d = (sc - uC_center) / uC_radius;
  return vec2(d.x * uC_rot.x + d.y * uC_rot.y, -d.x * uC_rot.y + d.y * uC_rot.x);
}
`

export const FS_COMP_IRIS = `${HEAD}
${COMP_BLEND}
${COMP_LOCAL}
uniform sampler2D uTex;
uniform vec4 uClip;      // aan/uit, cos, sin, offset
uniform float uClipSoft;
vec4 cmp_layer(vec2 sc) {
  vec2 p = cmp_local(sc);
  vec2 uv = p / ${(2 * DEVELOPED_MARGIN).toFixed(4)} + 0.5;
  vec4 t = texture(uTex, uv);
  float d = dot(p, uClip.yz);
  float h = max(uClipSoft * 0.5, fwidth(d));
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  if (uClip.x > 0.5) t *= 1.0 - smoothstep(uClip.w - h, uClip.w + h, d);
  return t;
}
${COMP_MAIN}`

export const FS_COMP_TEXT = `${HEAD}
${COMP_BLEND}
uniform sampler2D uTex;
uniform vec4 uRect;    // x, y, w, h in scene-eenheden
uniform vec3 uColor;   // lineair
vec4 cmp_layer(vec2 sc) {
  vec2 uv = (sc - uRect.xy) / uRect.zw;
  float a = texture(uTex, uv).a;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) a = 0.0;
  return vec4(uColor * a, a);
}
${COMP_MAIN}`

/** Bouwt de shader van een effect volgens het contract in effects/types.ts. */
export function effectShaderSource(uniformsGlsl: string, commonGlsl: string, effectGlsl: string): string {
  return `${HEAD}
${COMP_BLEND}
${COMP_LOCAL}
${uniformsGlsl}
${commonGlsl}
${effectGlsl}
vec4 cmp_layer(vec2 sc) { return effect(cmp_local(sc)); }
${COMP_MAIN}`
}

/** Tegel omzetten naar sRGB voor het uitlezen bij export. */
export const FS_ENCODE = `${HEAD}
${COLOR}
uniform sampler2D uSrc;
out vec4 o;
void main() {
  o = vec4(rc_toSrgb(texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).rgb), 1.0);
}`

/** De compositie op het scherm zetten, met de rand van het doek. */
export const FS_PRESENT = `${HEAD}
${COLOR}
uniform sampler2D uSrc;
uniform float uCanvasH;
uniform vec4 uFrame;     // x0, y0, x1, y1 in pixels (oorsprong linksboven)
uniform float uShowFrame;
uniform vec3 uBg;        // sRGB
out vec4 o;
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y);
  vec3 res = uBg;
  bool inside = fc.x >= uFrame.x && fc.y >= uFrame.y && fc.x <= uFrame.z && fc.y <= uFrame.w;
  if (inside) {
    res = rc_toSrgb(texelFetch(uSrc, ivec2(fc), 0).rgb);
    // Heel lichte ruis tegen strepen in donkere verlopen op een 8-bit scherm.
    float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    res += (n - 0.5) / 255.0;
  } else if (uShowFrame > 0.5) {
    vec2 dd = max(uFrame.xy - fc, fc - uFrame.zw);
    float dist = max(dd.x, dd.y);
    if (dist <= 1.5) res = vec3(0.42);
  }
  o = vec4(res, 1.0);
}`
