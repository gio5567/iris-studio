import type { EffectDefinition } from './types'

/** Stof: lichtende deeltjes en vonken die van de iris wegzweven. */
export const dustEffect: EffectDefinition = {
  kind: 'dust',
  label: 'Stof en vonken',
  description: 'Lichtende stofdeeltjes en vonken die van de iris wegzweven.',
  defaults: { strength: 0.85, size: 2.4, color: '#ffcf8a', useIrisColors: true, blend: 'screen', opacity: 1, layer: 'behind' },
  params: [
    { key: 'amount', label: 'Aantal deeltjes', min: 0, max: 1, step: 0.01, default: 0.55,
      help: 'Naar rechts komen er meer deeltjes rond de iris.' },
    { key: 'size', label: 'Grootte van de deeltjes', min: 0.3, max: 3, step: 0.01, default: 1.3,
      help: 'Maakt alle deeltjes groter of kleiner.' },
    { key: 'tail', label: 'Vonkstaart', min: 0, max: 1, step: 0.01, default: 0.35,
      help: 'Bij 0 zijn het ronde stofjes. Naar rechts krijgen ze een staart, zoals wegspattende vonken.' },
    { key: 'spread', label: 'Spreiding', min: 0, max: 1, step: 0.01, default: 0.65,
      help: 'Naar links blijven de deeltjes dicht bij de iris. Naar rechts verspreiden ze zich over het hele gebied.' },
    { key: 'bokeh', label: 'Onscherpe lichtvlekken', min: 0, max: 1, step: 0.01, default: 0.2,
      help: 'Voegt grote, zachte lichtvlekken toe, zoals onscherpe lichtjes op een foto.' },
    { key: 'sparkle', label: 'Schittering', min: 0, max: 1, step: 0.01, default: 0.6,
      help: 'Naar rechts krijgen de felste deeltjes een witte, schitterende kern.' },
  ],
  glsl: /* glsl */ `
vec3 dust_layer(vec2 p, float cell, float layerSeed, float amount, float size, float tail, float spreadPow, float sparkle) {
  vec2 so = fxSeed() + layerSeed;
  vec2 g = p / cell + so;
  vec2 base = floor(g);
  vec3 sum = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 id = base + vec2(float(i), float(j));
      vec2 h = hash22(id);
      vec2 h2 = hash22(id + 91.7);
      vec2 c = (id + 0.1 + 0.8 * h - so) * cell;
      float rc = length(c);
      float chance = amount * pow(fxFade(rc), spreadPow) * smoothstep(0.92, 1.12, rc);
      if (h2.x >= chance) continue;
      vec2 dir = c / max(rc, 1e-3);
      vec2 dp = p - c;
      float along = dot(dp, dir);
      float across = dot(dp, vec2(-dir.y, dir.x));
      float rad = cell * 0.05 * size * (0.35 + 1.65 * h2.y * h2.y);
      // De staart wijst terug naar de iris: het deeltje vliegt naar buiten.
      float stretch = 1.0 + tail * 14.0 * h.x;
      if (along < 0.0) along /= stretch;
      float d2 = (along * along + across * across) / (rad * rad);
      if (d2 > 30.0) continue;
      float core = exp(-d2 * 1.8);
      float halo = 0.12 / (1.0 + d2 * 1.5) * smoothstep(30.0, 8.0, d2);
      float bright = 0.35 + 0.65 * h.y;
      vec3 col = irisColorAt(atan(c.y, c.x));
      col = mix(col, vec3(1.0), clamp(sparkle * core * bright * 1.2, 0.0, 1.0));
      sum += col * (core * (1.0 + sparkle) + halo) * bright;
    }
  }
  return sum;
}

vec3 dust_bokeh(vec2 p, float amount) {
  const float cell = 0.5;
  vec2 so = fxSeed() + 300.0;
  vec2 g = p / cell + so;
  vec2 base = floor(g);
  vec3 sum = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 id = base + vec2(float(i), float(j));
      vec2 h = hash22(id);
      vec2 h2 = hash22(id + 43.1);
      vec2 c = (id + h - so) * cell;
      float rc = length(c);
      float rad = cell * (0.12 + 0.3 * h2.y);
      float chance = amount * 0.75 * fxFade(rc + rad) * smoothstep(0.95, 1.3, rc);
      if (h2.x >= chance) continue;
      float d = length(p - c) / rad;
      if (d >= 1.0) continue;
      // Een zachte schijf met een iets lichtere rand, zoals een onscherp lichtje.
      float disc = smoothstep(1.0, 0.82, d) * (0.6 + 0.4 * smoothstep(0.5, 0.95, d));
      sum += irisColorAt(atan(c.y, c.x)) * disc * (0.05 + 0.1 * h.x);
    }
  }
  return sum;
}

vec4 effect(vec2 p) {
  float r = length(p);
  float amount = u_params[0];
  float size = u_params[1];
  float tail = u_params[2];
  float spread = u_params[3];
  float bokeh = u_params[4];
  float sparkle = u_params[5];

  if (r >= u_size + 0.5) return vec4(0.0);
  float spreadPow = mix(3.5, 0.35, spread);
  vec3 rgb = vec3(0.0);
  rgb += dust_layer(p, 0.24, 0.0, amount, size, tail, spreadPow, sparkle);
  rgb += dust_layer(p, 0.15, 37.0, amount, size, tail, spreadPow, sparkle) * 0.9;
  rgb += dust_layer(p, 0.095, 74.0, amount * 0.9, size, tail, spreadPow, sparkle) * 0.75;
  rgb += dust_layer(p, 0.06, 111.0, amount * 0.8, size, tail, spreadPow, sparkle) * 0.6;
  if (bokeh > 0.0) rgb += dust_bokeh(p, bokeh);
  // Een heel zwakke waas van fijn stof bindt de deeltjes samen.
  float t = fxReach(r);
  rgb += effectColor() * 0.025 * pow(1.0 - t, 2.5) * smoothstep(0.9, 1.05, r) * step(r, u_size) * amount;

  rgb *= 1.35 * u_strength * fxFade(min(r, u_size)) * step(r, u_size);
  return fxOut(rgb);
}
`,
}
