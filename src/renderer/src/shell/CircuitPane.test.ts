import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { circuitEmptyReason, layoutCircuit } from '@shared/circuit/layout'
import { emptyDocument } from '@shared/model/document'
import type { HarnessDocument } from '@shared/model/schema'
import type { LibraryCatalog } from '@shared/parts/catalog'
import { buildExport } from '../fileOps'
import { CircuitPane, circuitPages, currentPage, tabForKey, ZOOM, zoomBy, zoomByWheel } from './CircuitPane'

const nothing = (): void => {}
const drawingOf = (doc: HarnessDocument, catalog?: LibraryCatalog) => ({ doc, layout: layoutCircuit(doc, catalog) })
const pane = (doc: HarnessDocument, catalog?: LibraryCatalog, page: string | null = null): string =>
  renderToStaticMarkup(
    createElement(CircuitPane, {
      drawing: drawingOf(doc, catalog),
      branding: {},
      page,
      onPage: nothing,
      onPageClick: nothing,
      onFocus: nothing,
      atRight: true
    })
  )
const tabs = (html: string): string[] => [...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => m[1])
const selectedTab = (html: string): string | undefined => html.match(/<button[^>]*aria-selected="true"[^>]*>(.*?)<\/button>/)?.[1]

describe('CircuitPane', () => {
  it('has a tab for each sheet, and shows the page as it is printed', () => {
    const { doc, catalog } = generatedFixture()
    const { sheets } = doc.circuit!
    const printed = buildExport(drawingOf(doc, catalog)).parts[0].pages
    const html = pane(doc, catalog, sheets[1].id)
    expect(tabs(html)).toHaveLength(4)
    expect(tabs(html)).toContain('2 Inputs A1')
    expect(selectedTab(html)).toBe('2 Inputs A1')
    expect(html).toContain(printed[1].svg)
    expect(html).not.toContain(printed[0].svg)
  })

  it('has a tab for the list of wires that are not drawn', () => {
    const { doc, catalog } = generatedFixture()
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
    const key = circuitPages(drawingOf(doc, catalog)).at(-1)!.key
    const html = pane(doc, catalog, key)
    expect(tabs(html).at(-1)).toBe('5 Not drawn')
    expect(html).toContain('>Not drawn: 2 wires<')
  })

  it('shows the first sheet when the chosen one is gone', () => {
    const { doc, catalog } = generatedFixture()
    const last = doc.circuit!.sheets[3].id
    doc.circuit!.sheets.pop()
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.sheetId !== last)
    const html = pane(doc, catalog, last)
    expect(selectedTab(html)).toBe(tabs(html)[0])
    expect(html).toContain('>sheet 1 of ')
  })

  it('follows its sheet when the order changes', () => {
    const { doc, catalog } = generatedFixture()
    const [first] = doc.circuit!.sheets
    doc.circuit!.sheets.reverse()
    expect(currentPage(circuitPages(drawingOf(doc, catalog)), first.id)?.number).toBe(4)
  })

  it('says why there is no page, without tabs or zoom', () => {
    for (const doc of [circuitFixture().doc, emptyDocument()]) {
      const html = pane(doc)
      expect(html).toContain(circuitEmptyReason(doc)!)
      for (const absent of ['<svg', 'role="tab', 'aria-label="Zoom"']) expect(html).not.toContain(absent)
    }
  })

  it('names its tabs, its page and its buttons for a screen reader', () => {
    const { doc, catalog } = generatedFixture()
    const html = pane(doc, catalog)
    expect(html).toContain('role="tablist" aria-label="Sheets"')
    const [, id] = html.match(/role="tabpanel" id="([^"]+)"/)!
    expect([...html.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1])).toEqual(Array(4).fill(id))
    // One stop for the Tab key; the arrows do the rest.
    expect([...html.matchAll(/role="tab"[^>]*tabindex="(-?\d)"/g)].map((m) => m[1])).toEqual(['0', '-1', '-1', '-1'])
    for (const name of ['Zoom out', 'Fit the sheet', 'Zoom in']) expect(html).toContain(`aria-label="${name}"`)
  })
})

describe('the keys of the sheet tabs', () => {
  it('go to the next, the previous, the first and the last, and around the ends', () => {
    expect(['ArrowRight', 'ArrowLeft', 'Home', 'End'].map((k) => tabForKey(k, 1, 4))).toEqual([2, 0, 0, 3])
    expect([tabForKey('ArrowRight', 3, 4), tabForKey('ArrowLeft', 0, 4)]).toEqual([0, 3])
    expect(tabForKey('Enter', 1, 4)).toBeNull()
  })
})

describe('zoom', () => {
  it('goes from half to four times the fit', () => {
    expect([ZOOM.min, ZOOM.max]).toEqual([0.5, 4])
    let zoom = 1
    for (let i = 0; i < 20; i++) zoom = zoomBy(zoom, ZOOM.step)
    expect(zoom).toBe(4)
    for (let i = 0; i < 40; i++) zoom = zoomBy(zoom, 1 / ZOOM.step)
    expect(zoom).toBe(0.5)
  })

  it('comes back to the fit exactly', () => {
    expect(zoomBy(zoomBy(1, ZOOM.step), 1 / ZOOM.step)).toBe(1)
  })

  it('takes a notch of a wheel for a step, and a pinch for much less', () => {
    expect(zoomByWheel(1, -120)).toBeGreaterThan(1.1)
    expect(zoomByWheel(1, -120)).toBeLessThan(1.5)
    expect(zoomByWheel(1, 120)).toBeLessThan(1)
    expect(zoomByWheel(1, -2)).toBeLessThan(1.05)
  })
})
