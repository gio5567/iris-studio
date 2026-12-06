import type { EffectDefinition } from './types'

/** Stralen: licht dat vanuit de rand van de iris naar buiten schiet. */
export const raysEffect: EffectDefinition = {
  kind: 'rays',
  label: 'Stralen',
  description: 'Lichtstralen die vanuit de iris naar buiten schieten, in de kleuren van de iris.',
  defaults: { strength: 0.8, size: 2.4, color: '#ffd28a', useIrisColors: true, blend: 'screen', opacity: 1, layer: 'behind' },
  params: [
    { key: 'count', label: 'Aantal stralen', min: 6, max: 90, step: 1, default: 34,
      help: 'Naar rechts komen er meer en smallere stralen. Naar links minder en bredere.' },
    { key: 'sharpness', label: 'Scherpte', min: 0, max: 1, step: 0.01, default: 0.55,
      help: 'Naar rechts worden de stralen strak afgetekend. Naar links vloeien ze zacht in elkaar over.' },
    { key: 'lengthVar', label: 'Lengteverschil', min: 0, max: 1, step: 0.01, default: 0.6,
      help: 'Bij 0 zijn alle stralen even lang. Naar rechts wisselen lange en korte stralen elkaar af, zoals bij een explosie.' },
    { key: 'fine', label: 'Fijne straaltjes', min: 0, max: 1, step: 0.01, default: 0.5,
      help: 'Voegt dunne lijntjes toe binnen de grote stralen, voor een fijner beeld.' },
    { key: 'twist', label: 'Draaiing', min: -1, max: 1, step: 0.01, default: 0,
      help: 'Buigt de stralen tot een draaikolk. Naar links of rechts bepaalt de draairichting; 0 is recht naar buiten.' },
    { key: 'core', label: 'Gloed aan de rand', min: 0, max: 1, step: 0.01, default: 0.45,
      help: 'Een felle, witte gloed waar de stralen uit de iris komen.' },
  ],
  glsl: /* glsl */ `
vec4 effect(vec2 p) {
  float r = length(p);
  float count = u_params[0];
  float sharp = u_params[1];
  float lenVar = u_params[2];
  float fine = u_params[3];
  float twist = u_params[4];
  float core = u_params[5];

  float t = fxReach(r);
  // De hoek waar deze straal de iris verlaat (bij draaiing schuift die op).
  float a = atan(p.y, p.x) - twist * 1.6 * t;
  vec2 dir = vec2(cos(a), sin(a));
  vec2 so = fxSeed();
  float rad = count / FX_TAU;

  float broad = vnoise(dir * rad + so);
  float mid = vnoise(dir * rad * 2.7 + so + 40.0 + r * vec2(0.35, -0.27));
  float thin = vnoise(dir * rad * 7.0 + so + 90.0);
  float ray = broad * (0.45 + 1.1 * mid);
  ray = mix(ray, ray * (0.3 + 1.4 * thin), fine);
  float lo = mix(0.02, 0.36, sharp);
  ray = smoothstep(lo, lo + mix(0.75, 0.22, sharp), ray);

  float len = mix(1.0, 0.22 + 0.78 * vnoise(dir * rad * 0.8 + so + 140.0), lenVar);
  len *= mix(1.0, 0.55 + 0.45 * ray, lenVar);
  float tt = t / max(len, 1e-3);
  float radial = pow(max(1.0 - tt, 0.0), 1.7) * step(r, u_size);
  float haze = pow(1.0 - t, 3.0) * step(r, u_size);
  float rim = exp(-max(r - 1.0, 0.0) * 7.0) * step(r, u_size);
  float inside = smoothstep(0.82, 1.0, r);

  vec3 col = irisColorAt(a);
  float hot = clamp(core * (0.7 * rim + 0.5 * ray * radial * radial), 0.0, 1.0);
  col = mix(col, vec3(1.0), hot);
  float intensity = u_strength * inside * (2.4 * ray * radial + 0.2 * haze + 1.1 * core * rim);
  return fxLight(col, intensity);
}
`,
}
