import type { EffectDefinition } from './types'

/** Rook: ijle slierten die om de iris kringelen. */
export const smokeEffect: EffectDefinition = {
  kind: 'smoke',
  label: 'Rook',
  description: 'IJle rookslierten die om de iris kringelen en langzaam oplossen.',
  defaults: { strength: 0.75, size: 2.3, color: '#dfe6f0', useIrisColors: true, blend: 'screen', opacity: 1, layer: 'behind' },
  params: [
    { key: 'scale', label: 'Grootte van de slierten', min: 0.4, max: 3, step: 0.01, default: 1,
      help: 'Naar rechts worden de rookslierten kleiner en drukker. Naar links groot en rustig.' },
    { key: 'curl', label: 'Kronkeling', min: 0, max: 1, step: 0.01, default: 0.6,
      help: 'Hoe sterk de rook kringelt. Naar links blijft het een zachte wolk.' },
    { key: 'rise', label: 'Opstijgen', min: 0, max: 1, step: 0.01, default: 0.35,
      help: 'Bij 0 hangt de rook rondom de iris. Naar rechts trekt de rook omhoog, zoals bij een kaars.' },
    { key: 'thin', label: 'IJlheid', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Naar rechts wordt de rook dunner, met meer zwart ertussen. Naar links dichter.' },
    { key: 'tint', label: 'Kleur in de rook', min: 0, max: 1, step: 0.01, default: 0.55,
      help: 'Bij 0 is de rook grijswit. Naar rechts neemt de rook de kleur van de iris (of de gekozen kleur) over.' },
    { key: 'wisps', label: 'Fijne draden', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Voegt dunne, scherpe draadjes rook toe voor een fijner beeld.' },
  ],
  glsl: /* glsl */ `
vec4 effect(vec2 p) {
  float r = length(p);
  float a = atan(p.y, p.x);
  float scale = u_params[0];
  float curl = u_params[1];
  float rise = u_params[2];
  float thin = u_params[3];
  float tint = u_params[4];
  float wisps = u_params[5];

  if (r >= u_size) return vec4(0.0);
  // Bij opstijgen reikt de rook naar boven verder dan naar beneden (y wijst omlaag).
  float up = 0.5 - 0.5 * p.y / max(r, 1e-3);
  float reachDir = mix(1.0, 0.4 + 0.6 * up * up, rise);
  // Een grillige buitenrand: rook houdt nergens op een nette cirkel op.
  reachDir *= 0.65 + 0.35 * (fxAngleNoise(a, 4.0, 210.0) * 0.6 + fxAngleNoise(a, 11.0, 260.0) * 0.4);
  float t = clamp((r - 1.0) / max((u_size - 1.0) * reachDir, 1e-3), 0.0, 1.0);
  float env = pow(1.0 - t, 1.5) * smoothstep(0.8, 1.08, r);
  if (env <= 0.0) return vec4(0.0);

  // Draai het ruisveld mee met de straal, zodat de rook om de iris kringelt.
  float ang = 0.9 * (1.0 - rise) * log(max(r, 0.3));
  float cs = cos(ang);
  float sn = sin(ang);
  vec2 q = mat2(cs, sn, -sn, cs) * p;
  q *= vec2(1.0, mix(1.0, 0.55, rise));
  q = q * scale * 0.9 + fxSeed();

  float amt = 0.3 + 1.9 * curl;
  vec2 o = vec2(fbm(q, 4), fbm(q + vec2(5.2, 1.3), 4));
  vec2 n = vec2(fbm(q + amt * o + vec2(1.7, 9.2), 4), fbm(q + amt * o + vec2(8.3, 2.8), 4));
  float d = fbm(q + amt * n, 5);
  float thread = 1.0 - abs(2.0 * fbm(q * 2.1 + 2.0 * amt * n + 31.0, 4) - 1.0);
  thread = pow(thread, 5.0);
  float patches = smoothstep(0.3, 0.62, fbm(q * 0.5 + 0.6 * o + 77.0, 3));

  float lo = mix(0.3, 0.56, thin);
  float dens = smoothstep(lo, lo + 0.45, d);
  dens = dens * dens * (0.35 + 0.65 * patches);
  dens = mix(dens, dens * 0.6 + thread * smoothstep(lo - 0.2, lo + 0.25, d) * (0.3 + 0.7 * patches) * 0.8, wisps);
  dens *= env;

  vec3 smokeCol = mix(vec3(0.8, 0.84, 0.9), irisColorAt(a + (o.x - 0.5) * 1.2), tint * 0.8);
  smokeCol *= 0.6 + 0.6 * n.y;
  return fxLight(smokeCol, u_strength * dens * 1.9);
}
`,
}
