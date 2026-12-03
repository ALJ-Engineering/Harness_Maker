import { describe, it, expect } from 'vitest'
import { partImagesFor } from './faceView'

describe('partImagesFor — photos with their face views attached', () => {
  const byStem = {
    '39-01_3045': { href: 'p', pxW: 4, pxH: 3 },
    '39-01_3045.face': { href: 'f', pxW: 2, pxH: 1 },
    LONE: { href: 'l', pxW: 1, pxH: 1 },
    'NOPHOTO.face': { href: 'n', pxW: 1, pxH: 1 }
  }
  it('keys by the real part number and attaches the face view with its side and width', () => {
    const r = partImagesFor(['39-01/3045'], byStem, { '39-01/3045': { side: 'wire', widthMm: 55 } })
    expect(r).toEqual({
      '39-01/3045': { href: 'p', pxW: 4, pxH: 3, face: { href: 'f', pxW: 2, pxH: 1, side: 'wire', widthMm: 55 } }
    })
  })
  it('leaves the face view off when the record names no side', () => {
    expect(partImagesFor(['39-01/3045'], byStem)).toEqual({ '39-01/3045': { href: 'p', pxW: 4, pxH: 3 } })
  })
  it('a side without a face picture is just the photo; no photo means no block at all', () => {
    expect(partImagesFor(['LONE', 'NOPHOTO'], byStem, { LONE: { side: 'mating' }, NOPHOTO: { side: 'wire' } })).toEqual({
      LONE: { href: 'l', pxW: 1, pxH: 1 }
    })
  })
})
