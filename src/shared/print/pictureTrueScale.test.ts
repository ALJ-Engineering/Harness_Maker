import { describe, it, expect } from 'vitest'
import {
  PICTURE_PAD,
  PICTURE_W,
  PHOTO_W_MAX,
  pictureBlockSize,
  renderPictureBlock,
  type PartImage
} from './picture'
import { partImagesFor } from '../parts/faceView'
import { parseLibraryPart } from '../parts/librarySchema'

const photo = (extra: Partial<PartImage> = {}): PartImage => ({ href: 'data:x', pxW: 400, pxH: 200, ...extra })

/** The `<image>` of the photo (the first one in the block). */
function imageAttrs(svg: string): Record<string, number> {
  const tag = /<image [^>]*>/.exec(svg)![0]
  const num = (k: string): number => Number(new RegExp(`${k}="([^"]+)"`).exec(tag)![1])
  return { x: num('x'), y: num('y'), width: num('width'), height: num('height') }
}

describe('true-scale photos (picture.widthMm)', () => {
  it('draws the photo at exactly its real size, centred in a panel of at least PICTURE_W', () => {
    const img = photo({ widthMm: 12 })
    const size = pictureBlockSize(img)
    expect(size.trueScale).toBe(true)
    expect(size.iw).toBe(12)
    expect(size.ih).toBe(6)
    expect(size.w).toBe(PICTURE_W)
    const a = imageAttrs(renderPictureBlock(size, img, 'Battery Ground'))
    expect(a.width).toBe(12)
    expect(a.height).toBe(6)
    expect(a.x).toBeCloseTo((PICTURE_W - 12) / 2)
  })

  it('widens the panel for a photo wider than the fixed block, and does not cap its height', () => {
    const img = photo({ widthMm: 50, pxH: 800 })
    const size = pictureBlockSize(img)
    expect(size.w).toBeCloseTo(50 + 2 * PICTURE_PAD)
    expect(size.ih).toBe(100)
    expect(size.imgH).toBeCloseTo(100 + 2 * PICTURE_PAD)
  })

  it('keeps the size when the photo is turned a quarter', () => {
    const img = photo({ widthMm: 12 })
    const size = pictureBlockSize(img, { rotationDeg: 90 })
    expect(size.iw).toBe(12)
    const svg = renderPictureBlock(size, img, 'x', { rotationDeg: 90 })
    const a = imageAttrs(svg)
    expect(a.width).toBeCloseTo(12)
    expect(a.height).toBeCloseTo(6)
    expect(size.imgH).toBeCloseTo(12 + 2 * PICTURE_PAD)
  })

  it('clamps a hand-edited width and ignores a bad one', () => {
    expect(pictureBlockSize(photo({ widthMm: 10_000 })).iw).toBe(PHOTO_W_MAX)
    expect(pictureBlockSize(photo({ widthMm: Number.NaN })).trueScale).toBeUndefined()
    expect(pictureBlockSize(photo({ widthMm: -3 })).trueScale).toBeUndefined()
  })

  it('leaves a photo without a width exactly as before', () => {
    const size = pictureBlockSize(photo())
    expect(size.trueScale).toBeUndefined()
    expect(size.w).toBe(PICTURE_W)
    expect(size.iw).toBe(PICTURE_W)
  })
})

describe('picture.widthMm in the library and the picture map', () => {
  it('parses a positive width and drops a bad one', () => {
    const rec = (picture: unknown): string =>
      JSON.stringify({ partNumber: 'R1', kind: 'terminal', description: 'ring', terminal: { kind: 'ring' }, picture })
    const ok = parseLibraryPart(rec({ widthMm: 12.5 }))
    expect('part' in ok && ok.part.picture).toEqual({ widthMm: 12.5 })
    const bad = parseLibraryPart(rec({ widthMm: 0 }))
    expect('part' in bad && bad.part.picture).toBeUndefined()
  })

  it('attaches the width to that part only', () => {
    const byStem = { A: photo(), B: photo() }
    const out = partImagesFor(['A', 'B'], byStem, {}, { A: 14 })
    expect(out.A.widthMm).toBe(14)
    expect(out.B.widthMm).toBeUndefined()
  })
})
