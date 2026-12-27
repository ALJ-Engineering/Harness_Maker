import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { circuitEmptyReason } from '@shared/circuit/layout'
import { demoDocument } from '@shared/model/document'
import type { HarnessDocument } from '@shared/model/schema'
import type { LibraryCatalog } from '@shared/parts/catalog'
import { drawingFindings } from '@shared/print/drawingFindings'
import { ExportDialog, exportSummary, type ExportSummary } from './ExportDialog'
import { buildExport } from './fileOps'

const nothing = (): void => {}

/** The dialog as the app opens it for `doc`, but for what `other` says. */
function dialog(doc: HarnessDocument, catalog?: LibraryCatalog, tileA4 = false, other: Partial<ExportSummary> = {}): string {
  const summary = { ...exportSummary(buildExport(doc, {}, {}, catalog), drawingFindings(doc, { catalog })), ...other }
  return renderToStaticMarkup(
    createElement(ExportDialog, {
      sheet: doc.drawing.sheet,
      summary,
      tileA4,
      onTileA4Change: nothing,
      onReveal: nothing,
      onExport: nothing,
      onClose: nothing
    })
  )
}
const items = (html: string): string[] => [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1])
const buttons = (html: string): string[] => [...html.matchAll(/<button class="panel__add[^>]*>(.*?)<\/button>/g)].map((m) => m[1])

describe('ExportDialog for a PLC schematic', () => {
  it('says what is printed, and asks nothing when all is well', () => {
    const { doc, catalog } = generatedFixture()
    const html = dialog(doc, catalog)
    expect(html).toContain('>Drawing: PLC schematic, A3 landscape<')
    expect(html).toContain('4 A3 schematic sheets + 5 A4 document pages = 9 pages')
    expect(buttons(html)).toEqual(['Cancel', 'Export…'])
    for (const absent of ['modal__warn', 'modal__info', 'modal__scroll', 'export-counts', 'disabled', 'Document Properties'])
      expect(html).not.toContain(absent)
  })

  it('counts a single sheet as one', () => {
    const { doc, catalog } = generatedFixture()
    const { sheets, placements } = doc.circuit!
    doc.circuit!.sheets = [sheets[0]]
    doc.circuit!.placements = placements.filter((p) => p.sheetId === sheets[0].id)
    doc.wires = doc.wires.slice(0, 9)
    expect(dialog(doc, catalog)).toContain('>1 A3 schematic sheet + 3 A4 document pages = 4 pages<')
  })

  it('does not offer to tile it, whatever the sheet of its formboard', () => {
    const { doc, catalog } = generatedFixture()
    const plain = dialog(doc, catalog)
    doc.drawing.sheet = { paper: 'Plotter297', orientation: 'landscape', lengthMm: 1000 }
    expect(dialog(doc, catalog, true)).toBe(plain)
  })

  it('lists the wires that are not drawn, then the warnings, then the parts without a symbol', () => {
    const { doc, catalog, parts } = generatedFixture()
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
    const html = dialog(doc, catalog)
    expect(html).toContain('Not drawn: 2 wires')
    expect(items(html)).toEqual([
      'W21 A1:Q1 – K1:A1 (K1.coil has no place on a sheet)',
      'W22 K1:A2 – XM1 (K1.coil has no place on a sheet)',
      'K1.coil has wires, but no place on a sheet'
    ])
    expect(html).toContain('5 A3 schematic sheets')
    expect(buttons(html)).toEqual(['Go back', 'Export anyway…'])
    expect(html).not.toContain('No symbol for')

    const boxes = dialog(doc)
    const order = ['Not drawn: ', 'warnings<', `No symbol for: ${parts.slice(0, 2).map((p) => p.partNumber).join(', ')}`]
    const at = order.map((text) => boxes.indexOf(text))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('goes back for a wire that is not drawn or a warning, but not for a missing symbol', () => {
    const { doc, catalog } = generatedFixture()
    const having = (other: Partial<ExportSummary>): string => dialog(doc, catalog, false, other)
    expect(buttons(having({ notDrawn: ['W21 A1:Q1 – K1:A1 (why)'] }))).toEqual(['Go back', 'Export anyway…'])
    expect(buttons(having({ warnings: ['K1.coil has wires'] }))).toEqual(['Go back', 'Export anyway…'])
    const quiet = having({ missingSymbols: ['EX-LAMP'] })
    expect(quiet).toContain('>1 part without a symbol<')
    expect(quiet).toContain('No symbol for: EX-LAMP')
    expect(buttons(quiet)).toEqual(['Cancel', 'Export…'])
  })

  it('scrolls all of its lists together, above the buttons', () => {
    const html = dialog(generatedFixture().doc)
    const [before, rest] = html.split('<div class="modal__scroll"')
    const [lists, after] = rest.split('<div class="modal__actions">')
    expect(before).not.toContain('modal__warn')
    // Said above the scroll area: a long list alone does not show that more follows.
    expect(before).toMatch(/data-testid="export-counts">\d+ wires not drawn, \d+ warnings, 8 parts without a symbol</)
    for (const text of ['Not drawn: ', 'warnings<', 'No symbol for: ']) expect(lists).toContain(text)
    expect(after).not.toContain('modal__warn')
  })

  it('cannot export before there is a layout, and says what to do', () => {
    const { doc, catalog } = circuitFixture()
    const html = dialog(doc, catalog)
    expect(html).toContain(circuitEmptyReason(doc)!)
    expect(html).toMatch(/<button class="panel__add panel__add--primary" disabled="">Export…<\/button>/)
    expect(buttons(html)).toEqual(['Cancel', 'Export…'])
    // One reason is enough: no list of every wire, and no count of pages.
    expect(items(html)).toEqual([])
    expect(html).not.toContain('schematic sheets')
  })
})

describe('ExportDialog for a formboard', () => {
  it('names the sheet of the document, and the one drawing page', () => {
    const html = dialog(demoDocument())
    expect(html).toContain('>Drawing: A3 297 × 420 mm, landscape — change in Document Properties<')
    expect(html).toContain('>1 drawing sheet + 3 A4 document pages = 4 pages<')
    expect(html).not.toContain('disabled')
    expect(html).not.toContain('export-tile-a4')
  })

  it('offers to tile the 297 mm roll', () => {
    const doc = demoDocument()
    doc.drawing.sheet = { paper: 'Plotter297', orientation: 'landscape', lengthMm: 1000 }
    expect(dialog(doc)).toContain('export-tile-a4')
    expect(dialog(doc, undefined, true)).toContain('A4 drawing sheets + 3 A4 document pages')
  })

  it('lists the overlaps as links, and what is outside the sheet in one line', () => {
    const doc = demoDocument()
    doc.drawing.sheetOrigin = { x: 0, y: 20 }
    doc.drawing.blocks = { pinout: { 'conn-x1': { x: 340, y: 50 } } }
    const html = dialog(doc)
    expect(html).toContain('data-testid="export-overlaps"')
    expect(html).toContain('<button class="modal__link">')
    expect(html).toContain('outside the drawing sheet — choose a larger sheet or move them')
    expect(html).toContain('have no picture')
    expect(buttons(html)).toEqual(['Go back', 'Export anyway…'])
  })
})
