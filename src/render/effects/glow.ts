import type { EffectDefinition } from './types'

/** Gloed: een zachte lichtkrans (halo) rond de iris. */
export const glowEffect: EffectDefinition = {
  kind: 'glow',
  label: 'Gloed',
  description: 'Een zachte lichtkrans rond de iris, alsof de iris zelf licht geeft.',
  defaults: { strength: 0.7, size: 1.8, color: '#7fb4ff', useIrisColors: true, blend: 'screen', opacity: 1, layer: 'behind' },
  params: [
    { key: 'softness', label: 'Zachtheid', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Naar rechts loopt de gloed heel geleidelijk uit. Naar links blijft het licht dicht bij de rand van de iris.' },
    { key: 'ring', label: 'Lichtrand', min: 0, max: 1, step: 0.01, default: 0.35,
      help: 'Een dunne, felle lijn van licht precies op de rand van de iris.' },
    { key: 'irregular', label: 'Onregelmatigheid', min: 0, max: 1, step: 0.01, default: 0.25,
      help: 'Bij 0 is de gloed overal even breed. Naar rechts wordt hij grillig, als de krans rond een zonsverduistering.' },
    { key: 'colorSpread', label: 'Kleur per kant', min: 0, max: 1, step: 0.01, default: 0.8,
      help: 'Naar rechts krijgt elke kant van de gloed de kleur van de iris aan die kant. Bij 0 heeft de hele gloed een kleur.' },
    { key: 'white', label: 'Witte kern', min: 0, max: 1, step: 0.01, default: 0.3,
      help: 'Maakt het licht vlak bij de iris witter en feller.' },
    { key: 'inner', label: 'Over de iris heen', min: 0, max: 1, step: 0.01, default: 0,
      help: 'Laat de gloed ook over de iris zelf vallen. Alleen zichtbaar als het effect voor de iris staat.' },
  ],
  glsl: /* glsl */ `
vec4 effect(vec2 p) {
  float r = length(p);
  float a = atan(p.y, p.x);
  float soft = u_params[0];
  float ring = u_params[1];
  float irregular = u_params[2];
  float colorSpread = u_params[3];
  float white = u_params[4];
  float inner = u_params[5];

  float wob = fxAngleNoise(a, 5.0, 0.0) * 0.65 + fxAngleNoise(a, 14.0, 31.0) * 0.35;
  float reach = mix(1.0, 0.3 + 0.7 * smoothstep(0.15, 0.85, wob), irregular);
  float t = clamp((r - 1.0) / max((u_size - 1.0) * reach, 1e-3), 0.0, 1.0);
  float f = pow(1.0 - t, mix(5.0, 1.6, soft));
  f *= mix(smoothstep(0.72, 1.0, r), 1.0, inner);

  float line = exp(-pow((r - 1.0) / 0.03, 2.0)) + 0.5 * exp(-pow((r - 1.0) / 0.1, 2.0));
  line *= step(r, u_size);

  vec3 col = mix(effectColor(), irisColorAt(a), colorSpread);
  col = mix(col, vec3(1.0), clamp(white * (f * f * f + 0.6 * line * ring), 0.0, 1.0));
  float intensity = u_strength * (1.5 * f + 1.8 * ring * line);
  return fxLight(col, intensity);
}
`,
}
