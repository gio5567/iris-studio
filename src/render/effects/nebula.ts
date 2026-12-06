import type { EffectDefinition } from './types'

/** Nevel: kleurige wolken en sterren, zoals een sterrenstelsel. */
export const nebulaEffect: EffectDefinition = {
  kind: 'nebula',
  label: 'Sterrennevel',
  description: 'Kleurige wolken met sterren rond de iris, zoals een nevel in het heelal.',
  defaults: { strength: 0.8, size: 2.4, color: '#8a6cff', useIrisColors: true, blend: 'screen', opacity: 1, layer: 'behind' },
  params: [
    { key: 'detail', label: 'Fijnheid van de wolken', min: 0.4, max: 3, step: 0.01, default: 1,
      help: 'Naar rechts worden de wolken kleiner en fijner. Naar links groot en rustig.' },
    { key: 'swirl', label: 'Draaiing', min: -1, max: 1, step: 0.01, default: 0.35,
      help: 'Draait de wolken rond de iris, als de armen van een sterrenstelsel. 0 is zonder draaiing.' },
    { key: 'stars', label: 'Sterren', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Hoeveel sterren er in de nevel staan. Bij 0 zijn er alleen wolken.' },
    { key: 'contrast', label: 'Contrast van de wolken', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Naar rechts ontstaan er duidelijke wolken met donkere gaten ertussen. Naar links een egale waas.' },
    { key: 'colorVar', label: 'Kleurvariatie', min: 0, max: 1, step: 0.01, default: 0.6,
      help: 'Naar rechts krijgen de wolken meer verschillende kleuren. Bij 0 blijft het bij de kleuren van de iris.' },
    { key: 'lanes', label: 'Donkere banen', min: 0, max: 1, step: 0.01, default: 0.4,
      help: 'Donkere stofbanen die door de wolken lopen en de nevel diepte geven.' },
  ],
  glsl: /* glsl */ `
vec3 nebula_hue(vec3 c, float angle) {
  // Draai de kleur rond de grijsas.
  float cs = cos(angle);
  float sn = sin(angle);
  vec3 k = vec3(0.57735);
  return c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);
}

float nebula_stars(vec2 p, float cell, float amount, float offset, out float tintSeed) {
  vec2 g = p / cell + fxSeed() + offset;
  vec2 id = floor(g);
  vec2 f = fract(g);
  vec2 h = hash22(id);
  vec2 h2 = hash22(id + 57.3);
  tintSeed = h2.y;
  if (h2.x > amount) return 0.0;
  vec2 d = f - (0.2 + 0.6 * h);
  float size = 0.035 + 0.11 * h.x * h.x * h.x;
  float dist = length(d) / size;
  float star = exp(-dist * dist * 2.5);
  // Een klein kruis van licht bij de grootste sterren.
  float flare = exp(-abs(d.x) / size * 6.0) * exp(-abs(d.y) / size * 0.9)
              + exp(-abs(d.y) / size * 6.0) * exp(-abs(d.x) / size * 0.9);
  star += 0.35 * flare * smoothstep(0.55, 1.0, h.x);
  return star * (0.35 + 0.65 * h.y);
}

vec4 effect(vec2 p) {
  float r = length(p);
  float a = atan(p.y, p.x);
  float detail = u_params[0];
  float swirl = u_params[1];
  float stars = u_params[2];
  float contrast = u_params[3];
  float colorVar = u_params[4];
  float lanes = u_params[5];

  float t = fxReach(r);
  float fade = fxFade(r) * smoothstep(0.8, 1.05, r);
  if (fade <= 0.0) return vec4(0.0);

  float ang = swirl * 1.9 * log(max(r, 0.3));
  float cs = cos(ang);
  float sn = sin(ang);
  vec2 q = mat2(cs, sn, -sn, cs) * p;
  q = q * detail * 1.25 + fxSeed();

  vec2 w = vec2(fbm(q + 3.1, 4), fbm(q + vec2(17.2, 9.7), 4));
  float d = fbm(q + 2.2 * (w - 0.5), 6);
  float fil = fbm(q * 2.4 + 2.6 * w + 50.0, 4);
  float big = fbm(q * 0.45 + 120.0, 3);

  float cloud = smoothstep(mix(0.12, 0.44, contrast), mix(0.9, 0.68, contrast), d);
  cloud *= 0.55 + 0.9 * fil;
  cloud *= mix(1.0, smoothstep(0.25, 0.7, big) * 1.3, 0.7);
  float lane = smoothstep(0.5, 0.72, fbm(q * 1.7 + 2.0 * w + 80.0, 4));
  cloud *= 1.0 - lanes * 0.9 * lane;
  float env = pow(1.0 - t, 1.25) * fade;

  vec3 base = irisColorAt(a + (w.x - 0.5) * 2.5 * colorVar);
  vec3 col = nebula_hue(base, (w.y - 0.5) * 3.2 * colorVar);
  col = mix(col, effectColor(), 0.25 * (1.0 - colorVar));
  col = max(col, 0.0);
  col = mix(col, vec3(1.0), 0.4 * cloud * cloud * cloud);
  vec3 rgb = col * cloud * env * 1.35;

  // Sterren: twee lagen, groot en klein.
  float tintA;
  float tintB;
  float sA = nebula_stars(p, 0.16, stars * 0.55, 0.0, tintA);
  float sB = nebula_stars(p, 0.07, stars * 0.7, 23.0, tintB) * 0.7;
  float starEnv = fade * (0.35 + 0.65 * pow(1.0 - t, 0.8));
  vec3 starCol = mix(vec3(1.0), base, 0.45 * max(tintA, tintB));
  rgb += starCol * (sA + sB) * starEnv * 1.6;

  rgb *= u_strength * 1.15;
  return fxOut(rgb);
}
`,
}
