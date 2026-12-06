// Contract tussen de effecten (GLSL) en de compositor die ze tekent.
// Wijzig dit bestand alleen vanuit de hoofdsessie.

import type { BlendMode, EffectKind } from '../../core/types'

export interface EffectParamDef {
  /** Sleutel in EffectLayer.params. */
  key: string
  label: string
  /** Uitleg in gewoon Nederlands voor de gebruiker. */
  help: string
  min: number
  max: number
  step: number
  default: number
}

export interface EffectDefinition {
  kind: EffectKind
  /** Naam in de app, bijvoorbeeld "Gloed". */
  label: string
  /** Een zin die uitlegt wat het effect doet. */
  description: string
  defaults: {
    strength: number
    size: number
    color: string
    useIrisColors: boolean
    blend: BlendMode
    opacity: number
    layer: 'behind' | 'front'
  }
  /** Extra regelaars, hoogstens 8. Ze komen in deze volgorde in u_params[i]. */
  params: EffectParamDef[]
  /**
   * GLSL ES 3.00 die precies deze functie definieert:
   *
   *   vec4 effect(vec2 p);
   *
   * - `p` is de positie ten opzichte van het midden van de iris, in
   *   irisstralen (lengte 1.0 = de rand van de iris), in het lokale stelsel
   *   van de iris (draaiing van de plaatsing is al verrekend). y wijst omlaag.
   * - Geef VOORVERMENIGVULDIGDE, LINEAIRE RGBA terug (rgb <= a is niet
   *   verplicht; bij 'add'/'screen' telt alleen rgb).
   * - Het effect mag overal op het doek iets tekenen; laat het zelf uitdoven
   *   voorbij u_size.
   * - Gebruik de uniforms uit EFFECT_UNIFORMS_GLSL en de hulpfuncties uit
   *   EFFECT_COMMON_GLSL (./common.ts). Declareer zelf geen uniforms.
   * - Geef hulpfuncties een voorvoegsel met de naam van het effect
   *   (bijvoorbeeld glow_falloff) zodat namen niet botsen.
   */
  glsl: string
}

/**
 * Uniforms die de compositor voor elk effect zet. De compositor plakt dit
 * blok, daarna EFFECT_COMMON_GLSL, daarna EffectDefinition.glsl in de shader.
 */
export const EFFECT_UNIFORMS_GLSL = /* glsl */ `
uniform float u_strength;      // 0..1
uniform float u_size;          // reikwijdte in irisstralen
uniform vec3  u_color;         // gekozen kleur, lineair RGB
uniform float u_useIrisColors; // 0.0 of 1.0
uniform float u_seed;          // willekeurig getal per laag
uniform float u_params[8];     // extra regelaars, volgorde van EffectDefinition.params
uniform sampler2D u_irisRing;  // 256 x 1: gemiddelde iriskleur per hoek, lineair RGB.
                               // u = atan(p.y, p.x) / (2*PI) + 0.5
uniform vec3  u_irisAvg;       // gemiddelde iriskleur, lineair RGB
uniform float u_pupilRadius;   // pupilstraal in irisstralen (ca. 0.2 .. 0.5)
`

/**
 * EFFECT_COMMON_GLSL (in ./common.ts) moet minstens deze functies bieden:
 *
 *   float hash11(float n);  float hash21(vec2 p);  vec2 hash22(vec2 p);
 *   float vnoise(vec2 p);                 // waardenruis 0..1
 *   float fbm(vec2 p, int octaves);       // fractale ruis 0..1
 *   vec3  irisColorAt(float angle);       // kleur bij hoek: u_color of de
 *                                         // iriskleur, afhankelijk van u_useIrisColors
 *   vec3  effectColor();                  // u_color of u_irisAvg
 */
