import type { EffectDefinition } from './types'

/** Water: kringen en druppels rond de iris. */
export const waterEffect: EffectDefinition = {
  kind: 'water',
  label: 'Water',
  description: 'Rimpelingen en druppels, alsof de iris in het water is gevallen.',
  defaults: { strength: 0.8, size: 2.1, color: '#7fd6ff', useIrisColors: true, blend: 'screen', opacity: 1, layer: 'behind' },
  params: [
    { key: 'rings', label: 'Aantal rimpelingen', min: 1, max: 16, step: 1, default: 5,
      help: 'Hoeveel kringen er rond de iris liggen.' },
    { key: 'wave', label: 'Sterkte van de rimpelingen', min: 0, max: 1, step: 0.01, default: 0.7,
      help: 'Hoe helder de kringen zijn. Bij 0 ziet u alleen druppels.' },
    { key: 'irregular', label: 'Onregelmatigheid', min: 0, max: 1, step: 0.01, default: 0.35,
      help: 'Bij 0 zijn de kringen perfect rond. Naar rechts golven ze, zoals op echt water.' },
    { key: 'drops', label: 'Druppels', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Hoeveel losse druppels er rond de iris liggen. Bij 0 zijn er alleen kringen.' },
    { key: 'dropSize', label: 'Grootte van de druppels', min: 0.3, max: 2, step: 0.01, default: 1,
      help: 'Maakt alle druppels groter of kleiner.' },
    { key: 'gloss', label: 'Glans', min: 0, max: 1, step: 0.01, default: 0.6,
      help: 'Hoe sterk het licht op het water en de druppels weerkaatst.' },
  ],
  glsl: /* glsl */ `
const vec2 water_light = vec2(-0.6, -0.8); // het licht komt van linksboven

vec3 water_drops(vec2 p, float amount, float dropSize, float gloss) {
  const float cell = 0.2;
  vec2 so = fxSeed() + 61.0;
  vec2 g = p / cell + so;
  vec2 base = floor(g);
  vec3 sum = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 id = base + vec2(float(i), float(j));
      vec2 h = hash22(id);
      vec2 h2 = hash22(id + 19.7);
      vec2 c = (id + 0.15 + 0.7 * h - so) * cell;
      float rc = length(c);
      float rad = cell * 0.42 * dropSize * (0.18 + 0.82 * h2.y * h2.y);
      // Geen halve druppels achter de iris, en minder druppels verder weg.
      float chance = amount * 0.8 * pow(fxFade(rc + rad), 0.6) * step(1.03 + rad, rc);
      if (h2.x >= chance) continue;
      vec2 dp = (p - c) / rad;
      float d = length(dp);
      if (d >= 1.0) continue;
      float edge = smoothstep(1.0, 0.9, d);
      float z = sqrt(max(1.0 - d * d, 0.0));
      vec3 col = irisColorAt(atan(c.y, c.x));
      // Licht dat door de druppel valt: een heldere sikkel aan de kant tegenover de lamp.
      float through = pow(clamp(dot(dp, -water_light) * 0.5 + 0.5, 0.0, 1.0), 2.5) * (0.25 + 0.75 * d * d);
      float rim = pow(d, 6.0) * 0.35;
      vec3 n = vec3(dp, z);
      float spec = pow(max(dot(n, normalize(vec3(water_light * 0.75, 0.75))), 0.0), 48.0);
      vec3 rgb = col * (0.07 + 0.95 * through + rim) + vec3(1.0) * spec * (0.4 + 1.4 * gloss);
      sum += rgb * edge;
    }
  }
  return sum;
}

vec4 effect(vec2 p) {
  float r = length(p);
  float a = atan(p.y, p.x);
  float rings = u_params[0];
  float wave = u_params[1];
  float irregular = u_params[2];
  float drops = u_params[3];
  float dropSize = u_params[4];
  float gloss = u_params[5];

  if (r >= u_size) return vec4(0.0);
  vec2 dir = p / max(r, 1e-3);
  float t = fxReach(r);
  float fade = fxFade(r) * smoothstep(0.9, 1.02, r);

  // Rimpelingen: kringen die naar buiten toe verder uit elkaar liggen en vervagen.
  float wob = fbm(p * 1.3 + fxSeed(), 3) - 0.5;
  float wob2 = fbm(p * 3.1 + fxSeed() + 13.0, 3) - 0.5;
  float phase = rings * pow(t, 0.8) + irregular * (1.6 * wob + 0.22 * wob2);
  float s = sin(phase * FX_TAU);
  float c = cos(phase * FX_TAU);
  float crest = pow(0.5 + 0.5 * s, 12.0);
  // De kant van elke golf die naar het licht is gekeerd, glanst.
  float facing = dot(dir, water_light);
  float glint = pow(clamp(0.5 + 0.5 * c * sign(facing), 0.0, 1.0), 10.0) * abs(facing);
  float decay = pow(1.0 - t, 1.4);
  float shade = 0.55 + 0.45 * (0.5 - 0.5 * facing);

  vec3 col = irisColorAt(a);
  vec3 rgb = col * crest * shade * decay * wave * 1.5;
  rgb += mix(col, vec3(1.0), 0.75) * glint * decay * wave * gloss * 1.3;
  rgb += col * 0.05 * decay * decay * wave;
  rgb *= fade;

  rgb += water_drops(p, drops, dropSize, gloss);
  rgb *= u_strength * 1.3;
  return fxOut(rgb);
}
`,
}
