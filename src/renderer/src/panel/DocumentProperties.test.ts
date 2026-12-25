import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { circuitFixture } from '@shared/circuit/fixture'
import { demoDocument } from '@shared/model/document'
import type { HarnessDocument } from '@shared/model/schema'
import { ipcToleranceTable } from './toleranceEdit'
import { DocumentProperties } from './DocumentProperties'

const panel = (doc: HarnessDocument): string =>
  renderToStaticMarkup(createElement(DocumentProperties, { doc, library: { dir: null, parts: [], catalog: undefined } }))

describe('DocumentProperties', () => {
  it('offers the two drawing types, and shows the one it is', () => {
    expect(panel(demoDocument())).toContain('<option value="formboard" selected="">Formboard harness</option><option value="circuit">PLC schematic</option>')
    expect(panel(circuitFixture().doc)).toContain('<option value="circuit" selected="">PLC schematic</option>')
  })

  it('has rails and Generate for a PLC schematic only', () => {
    for (const text of ['Rails', '>Generate<', 'Formboard sheet']) {
      expect(panel(circuitFixture().doc)).toContain(text)
      expect(panel(demoDocument())).not.toContain(text)
    }
  })

  it('does not speak of drawn lengths in a PLC schematic, where nobody draws one', () => {
    const { doc } = circuitFixture()
    doc.drawing.toleranceTable = ipcToleranceTable()
    expect(panel(doc)).not.toMatch(/than drawn/)
    delete doc.drawing.type
    expect(panel(doc)).toContain('How much longer than drawn')
  })
})
