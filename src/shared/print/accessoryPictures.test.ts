import { describe, it, expect } from 'vitest'
import { EXTRA_W, PICTURE_W, pictureBlockSize, renderPictureBlock, type PartImage } from './picture'
import { bodyPartNumbers, usedPictureParts } from './exportSet'
import { accessoryPartNumbers } from '../model/bodyParts'
import { demoDocument } from '../model/document'

const photo = (extra: Partial<PartImage> = {}): PartImage => ({ href: 'data:p', pxW: 400, pxH: 300, ...extra })

describe('accessory panels in a picture block', () => {
  it('adds one EXTRA_W panel per accessory, captioned with its part number', () => {
    const img = photo({ extras: [{ href: 'data:hood', pxW: 300, pxH: 300, caption: '09670090443' }] })
    const size = pictureBlockSize(img)
    expect(size.w).toBe(PICTURE_W + EXTRA_W)
    expect(size.extrasW).toBe(EXTRA_W)
    const svg = renderPictureBlock(size, img, 'X1')
    expect(svg).toContain('class="accessory" href="data:hood"')
    expect(svg).toContain('09670090443')
    // the housing photo keeps its own fixed panel on the left
    expect(svg).toMatch(new RegExp(`<image href="data:p" x="1" y="1" width="${PICTURE_W - 2}"`))
  })

  it('takes the taller image for the shared row', () => {
    const img = photo({ pxH: 100, extras: [{ href: 'data:tall', pxW: 100, pxH: 300, caption: 'B' }] })
    expect(pictureBlockSize(img).imgH).toBeGreaterThan(pictureBlockSize(photo({ pxH: 100 })).imgH)
  })

  it('leaves a block without accessories exactly as before', () => {
    const size = pictureBlockSize(photo())
    expect(size.extrasW).toBeUndefined()
    expect(size.w).toBe(PICTURE_W)
  })
})

describe('accessory part numbers', () => {
  it('lists a connector accessory for loading and inlining', () => {
    const doc = demoDocument()
    const c = doc.connectors[0]
    c.housing = { partNumber: 'HSG' }
    c.accessories = [{ partNumber: 'HOOD' }, { partNumber: 'HOOD' }]
    expect(accessoryPartNumbers(doc, c.id)).toEqual(['HOOD'])
    expect(bodyPartNumbers(doc)).toContain('HOOD')
    const images = { HSG: photo(), HOOD: photo() }
    const placed = usedPictureParts(doc, images)
    if (placed.includes('HSG')) expect(placed).toContain('HOOD')
  })
})
