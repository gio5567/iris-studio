// Hulpfuncties die elk effect mag gebruiken. De compositor plakt dit blok na
// EFFECT_UNIFORMS_GLSL en voor de GLSL van het effect.
//
// Alles rekent in `p` (irisstralen), nooit in pixels: zo is een effect in een
// klein voorbeeld en in een grote export precies hetzelfde plaatje.

export const EFFECT_COMMON_GLSL = /* glsl */ `
#define FX_PI 3.14159265359
#define FX_TAU 6.28318530718

// --- willekeur (zonder sin, dus gelijk op elke videokaart) ---
float hash11(float n) {
  n = fract(n * 0.1031);
  n *= n + 33.33;
  n *= n + n;
  return fract(n);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

/** Verschuiving in het ruisveld die bij u_seed hoort. */
vec2 fxSeed() {
  float s = mod(u_seed, 4096.0);
  return vec2(hash11(s + 1.7), hash11(s + 9.3)) * 180.0 + 7.0;
}

// --- ruis ---
/** Waardenruis 0..1. */
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/** Fractale ruis 0..1, hoogstens 6 lagen. */
float fbm(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    sum += amp * vnoise(p);
    norm += amp;
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 11.3;
    amp *= 0.5;
  }
  return sum / max(norm, 1e-4);
}

/** Ruis langs de hoek, zonder naad bij 180 graden. freq = aantal bobbels per rondje. */
float fxAngleNoise(float angle, float freq, float offset) {
  float rad = freq / FX_TAU;
  return vnoise(vec2(cos(angle), sin(angle)) * rad + fxSeed() + offset);
}

// --- kleur ---
float fxLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

/**
 * Maakt een (vaak donkere) iriskleur geschikt als lichtkleur: zelfde tint,
 * maar helder en iets verzadigder.
 */
vec3 fxLightColor(vec3 c) {
  float m = max(max(c.r, c.g), c.b);
  c = c / max(m, 0.02);
  float l = fxLuma(c);
  c = max(mix(vec3(l), c, 1.6), 0.0);
  return mix(vec3(1.0), c, smoothstep(0.0, 0.03, m));
}

vec3 fxRing(float angle) {
  return texture(u_irisRing, vec2(fract(angle / FX_TAU + 0.5), 0.5)).rgb;
}

/** Kleur bij een hoek: de gekozen kleur, of de kleur van de iris aan die kant. */
vec3 irisColorAt(float angle) {
  if (u_useIrisColors < 0.5) return u_color;
  // Drie monsters: een enkele afwijkende vezel geeft zo geen harde kleurstreep.
  vec3 c = fxRing(angle) * 0.5 + fxRing(angle - 0.06) * 0.25 + fxRing(angle + 0.06) * 0.25;
  return fxLightColor(c);
}

/** Een kleur voor het hele effect: de gekozen kleur, of de gemiddelde iriskleur. */
vec3 effectColor() {
  if (u_useIrisColors < 0.5) return u_color;
  return fxLightColor(u_irisAvg);
}

// --- vorm ---
/** 0 op de irisrand, 1 op de uiterste reikwijdte (u_size). */
float fxReach(float r) {
  return clamp((r - 1.0) / max(u_size - 1.0, 1e-3), 0.0, 1.0);
}

/** Zachte uitdoving: 1 dicht bij de iris, precies 0 op u_size. */
float fxFade(float r) {
  float t = fxReach(r);
  float f = 1.0 - t;
  return f * f * (3.0 - 2.0 * f) * step(r, u_size);
}

/**
 * Zachte begrenzing: fel licht loopt geleidelijk naar 1 toe in plaats van
 * hard wit te worden, en de kleur blijft daarbij behouden.
 */
vec3 fxTone(vec3 rgb) {
  rgb = max(rgb, 0.0);
  float m = max(max(rgb.r, rgb.g), rgb.b);
  return rgb * ((1.0 - exp(-m)) / max(m, 1e-4));
}

/** Maakt van licht (lineair RGB) een voorvermenigvuldigde lineaire RGBA. */
vec4 fxOut(vec3 rgb) {
  rgb = fxTone(rgb);
  return vec4(rgb, max(max(rgb.r, rgb.g), rgb.b));
}

/** Maakt van kleur en helderheid een voorvermenigvuldigde lineaire RGBA. */
vec4 fxLight(vec3 color, float intensity) {
  return fxOut(color * max(intensity, 0.0));
}
`
