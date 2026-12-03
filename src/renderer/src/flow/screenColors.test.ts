import { describe, it, expect } from 'vitest'
import { strokeForColor, WIRE_EDGE } from '@shared/model/colors'
import { screenWire, relativeLuminance, NEAR_BLACK_LUMINANCE, DARK_WIRE_EDGE } from './screenColors'

const IEC = ['BK','BN','RD','OG','YE','GN','BU','VT','GY','WH','PK','GNYE','TQ','SR','GD']

describe('screenWire', () => {
  it('draws every colour as itself in both themes — black stays black, white stays white', () => {
    for (const base of IEC) {
      expect(screenWire(base, 'dark').stroke).toBe(strokeForColor(base))
      expect(screenWire(base, 'light').stroke).toBe(strokeForColor(base))
    }
  })

  it('outlines only black on a dark canvas and only white on a light one', () => {
    expect(IEC.filter((b) => screenWire(b, 'dark').edge)).toEqual(['BK'])
    expect(screenWire('bk', 'dark').edge).toBe(DARK_WIRE_EDGE)
    expect(IEC.filter((b) => screenWire(b, 'light').edge)).toEqual(['WH'])
    expect(screenWire('WH', 'light').edge).toBe(WIRE_EDGE)
  })

  it('outlines a near-black hex on a dark canvas but not a mid-tone one', () => {
    expect(screenWire('#1a1b1e', 'dark').edge).toBe(DARK_WIRE_EDGE)
    expect(screenWire('#6d4c41', 'dark').edge).toBeNull()
  })

  it('keeps the invalid-hex fallback', () => {
    expect(screenWire('#zzz', 'dark').stroke).toBe('#555')
    expect(screenWire('nonsense', 'dark').stroke).toBe('#555')
  })

  it('puts the threshold below every IEC colour except black', () => {
    for (const base of IEC.filter((b) => b !== 'BK')) {
      expect(relativeLuminance(strokeForColor(base))).toBeGreaterThan(NEAR_BLACK_LUMINANCE)
    }
    expect(relativeLuminance(strokeForColor('BK'))).toBeLessThan(NEAR_BLACK_LUMINANCE)
  })
})
