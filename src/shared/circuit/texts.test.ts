import { describe, it, expect } from 'vitest'
import { wrapAll } from '../print/text'
import { widthMm, wrap, wrapLabel } from './texts'

describe('wrap', () => {
  it('keeps a value and its unit together, also where that is longer than the line', () => {
    expect(wrap('BK 1.5 mm²', 2.2, 11)).toEqual(['BK', '1.5 mm²'])
    expect(wrap('GN/YE 18 AWG', 2.2, 12)).toEqual(['GN/YE', '18 AWG'])
    expect(widthMm('1.5 mm²', 2.2)).toBeGreaterThan(8)
    expect(wrap('BK 1.5 mm²', 2.2, 8)).toEqual(['BK', '1.5 mm²'])
    expect(wrap('2.5 mm² 4 mm²', 2.2, 6)).toEqual(['2.5 mm²', '4 mm²'])
    expect(wrapLabel({ number: 'W7', text: 'BK 1.5 mm²' }, 2.2, 8)).toEqual(['W7', 'BK', '1.5 mm²'])
  })

  it('breaks other words as before', () => {
    expect(wrap('BK 1.5 mm²', 2.2, 20)).toEqual(['BK 1.5 mm²'])
    for (const text of ['Pump 2 left side', 'TB1-L1-LEFT', '12 AWGX'])
      for (const mm of [4, 6, 8]) expect(wrap(text, 2.2, mm)).toEqual(wrapAll(text, 2.2, mm * 0.88))
  })
})
