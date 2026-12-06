import { expect, test } from 'vitest'
import { makeSyntheticEye } from './syntheticIris'

test('maakt een oog met een donkere pupil en een lichter oogwit', () => {
  const { raster, truth } = makeSyntheticEye({ width: 300, height: 200, noise: 0, reflections: false })
  const at = (x: number, y: number) => raster.data[(Math.round(y) * raster.width + Math.round(x)) * 4 + 1]
  expect(at(truth.pupil.cx, truth.pupil.cy)).toBeLessThan(3000)
  expect(at(truth.iris.cx + truth.iris.rx * 0.7, truth.iris.cy)).toBeGreaterThan(8000)
})
