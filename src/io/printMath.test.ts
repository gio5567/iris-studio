import { expect, it } from 'vitest'
import { parseCm } from './printMath'

it('leest afmetingen in cm zoals mensen ze typen', () => {
  expect(parseCm('30')).toBe(30)
  expect(parseCm('29,7')).toBe(29.7)
  expect(parseCm(' 42.0 cm ')).toBe(42)
  expect(parseCm('29,74')).toBe(29.7)
  expect(parseCm('')).toBeNull()
  expect(parseCm('abc')).toBeNull()
  expect(parseCm('2')).toBeNull()
  expect(parseCm('500')).toBeNull()
})
