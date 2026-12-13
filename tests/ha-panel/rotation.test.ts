import { describe, expect, it } from 'vitest'
import { rotateDeltaFor } from '../../src/ha-panel/rotation'

const QUARTERS = [0, 90, 180, 270] as const

describe('rotateDeltaFor', () => {
  it('is (target - base) mod 360 for every combination — exact values, not parity', () => {
    for (const base of QUARTERS) {
      for (const target of QUARTERS) {
        expect(rotateDeltaFor({ rotationDegrees: base }, target)).toBe((target - base + 360) % 360)
      }
    }
    // The sign matters: base - target would also transpose correctly.
    expect(rotateDeltaFor({ rotationDegrees: 90 }, 0)).toBe(270)
    expect(rotateDeltaFor({ rotationDegrees: 270 }, 0)).toBe(90)
  })

  it('refuses a missing spec or base rotation instead of assuming 0', () => {
    expect(() => rotateDeltaFor(undefined, 90)).toThrow(/description/)
    expect(() => rotateDeltaFor({}, 90)).toThrow(/rotation/)
    expect(() => rotateDeltaFor({ rotationDegrees: 45 }, 90)).toThrow(/rotation/)
  })
})
