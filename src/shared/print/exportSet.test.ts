import { describe, expect, it } from 'vitest'
import { demoDocument } from '../model/document'
import { bodyPartNumbers, drawingSetFileName, exportBase, pdfTitle } from './exportSet'

describe('export names', () => {
  it('derives the base from the file path', () => {
    expect(exportBase(null)).toBe('harness')
    expect(exportBase('C:\\h\\B133-002.json')).toBe('B133-002')
    expect(exportBase('/h/loom.harness.json')).toBe('loom')
  })

  it('offers <base>-drawing-set[-A4].pdf', () => {
    expect(drawingSetFileName('C:\\h\\B133-002.json')).toBe('B133-002-drawing-set.pdf')
    expect(drawingSetFileName('C:\\h\\B133-002.json', true)).toBe('B133-002-drawing-set-A4.pdf')
  })

  it('titles the PDF with part number and revision', () => {
    const doc = demoDocument()
    doc.drawing.titleBlock = { ...doc.drawing.titleBlock, partNumber: 'B133-002', revision: 'V1' }
    expect(pdfTitle(doc, 'x')).toBe('B133-002 V1')
  })
})

describe('bodyPartNumbers', () => {
  it('lists each body part number once, in order', () => {
    const doc = demoDocument()
    doc.connectors[0].housing = { partNumber: 'HSG-A' }
    if (doc.connectors[1]) doc.connectors[1].housing = { partNumber: 'HSG-A' }
    expect(bodyPartNumbers(doc).filter((p) => p === 'HSG-A')).toEqual(['HSG-A'])
  })
})
