import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { bodyRemoval, commitDesignator, inspectorHeader, presentSelection, SegmentInfo, WireEditor } from './PropertiesPanel'
import { computeCutList } from '@shared/export/bom'
import { demoDocument } from '@shared/model/document'
import type { HarnessDocument, Wire } from '@shared/model/schema'
import { wiringTable } from '@shared/print/tableData'
import type { PartsLibrary } from '../usePartsLibrary'

const library = { dir: null, parts: [], byPn: new Map(), resolve: () => undefined } as unknown as PartsLibrary

describe('bodyRemoval (the header Remove button)', () => {
  it('labels a connector by kind and names the wires that go with it', () => {
    const doc = demoDocument()
    const conn = doc.connectors[0]
    const r = bodyRemoval(doc, { kind: 'node', id: conn.id }, 'schematic')
    expect(r?.label).toBe('Remove connector')
    const cavs = new Set(conn.cavities.map((c) => c.id))
    const n = doc.wires.filter((w) => w.ends.some((e) => e.type === 'cavity' && cavs.has(e.cavityId))).length
    expect(n).toBeGreaterThan(0)
    expect(r?.title).toBe(`Removes ${conn.designator} and ${n} wire${n === 1 ? '' : 's'}`)
  })

  it('a body with no wires says so without a count', () => {
    const doc = demoDocument()
    doc.splices.push({ id: 'sp-1', designator: 'SP1', kind: 'butt' })
    expect(bodyRemoval(doc, { kind: 'node', id: 'sp-1' }, 'schematic')).toEqual({
      label: 'Remove splice',
      title: 'Removes SP1'
    })
  })

  it('labels a free terminal', () => {
    const doc = demoDocument()
    const ft = doc.freeTerminals[0]
    expect(bodyRemoval(doc, { kind: 'node', id: ft.id }, 'schematic')?.label).toBe('Remove terminal')
  })

  it('names the demo terminal by designator', () => {
    const doc = demoDocument()
    const ft = doc.freeTerminals.find((f) => f.id === 'ft-bplus')!
    expect(bodyRemoval(doc, { kind: 'node', id: ft.id }, 'schematic')?.title).toBe('Removes T1 and 1 wire')
  })

  it('is absent on the formboard, for wires, and for unknown ids', () => {
    const doc = demoDocument()
    expect(bodyRemoval(doc, { kind: 'node', id: doc.connectors[0].id }, 'formboard')).toBeNull()
    expect(bodyRemoval(doc, { kind: 'edge', id: doc.wires[0].id }, 'schematic')).toBeNull()
    expect(bodyRemoval(doc, { kind: 'node', id: 'nope' }, 'schematic')).toBeNull()
  })
})

describe('commitDesignator', () => {
  it('trims, and refuses blank', () => {
    expect(commitDesignator('  ')).toBeNull()
    expect(commitDesignator('')).toBeNull()
    expect(commitDesignator(' SP3 ')).toBe('SP3')
  })
})

describe('inspectorHeader for terminals and splices', () => {
  it('leads with the designator', () => {
    const doc = demoDocument()
    const ft = doc.freeTerminals.find((f) => f.id === 'ft-bplus')!
    const h = inspectorHeader(doc, { kind: 'node', id: ft.id })
    expect(h.title).toBe('T1')
    expect(h.subtitle).toBe(`Free terminal · ${ft.kind}${ft.landsOn ? ` · ${ft.landsOn}` : ''}`)
    doc.splices.push({ id: 'sp-1', designator: 'SP1', kind: 'butt' })
    expect(inspectorHeader(doc, { kind: 'node', id: 'sp-1' })).toEqual({ title: 'SP1', subtitle: 'Splice · butt' })
  })
})

describe('the name of a wire', () => {
  /** The demo with a cable of two cores and a drain beside its first wire, and before it in the document. */
  const cabled = (): HarnessDocument => {
    const doc = demoDocument()
    const { path } = doc.wireRoutes.find((r) => r.wireId === doc.wires[0].id)!
    const core = (id: string, more: Partial<Wire>): Wire => ({ ...structuredClone(doc.wires[0]), id, cableId: 'cable-1', ...more })
    const cores = [core('a', { coreName: 'Black-1' }), core('b', { color: { base: 'RD' } }), core('d', {})]
    doc.wires.unshift(...cores)
    doc.wireRoutes.unshift(...cores.map(({ id }) => ({ wireId: id, path: [...path] })))
    doc.cables = [{ id: 'cable-1', name: 'C1', coreWireIds: ['a', 'b'], shield: { present: true, drainWireId: 'd' } }]
    return doc
  }
  const title = (doc: HarnessDocument, id: string): string => inspectorHeader(doc, { kind: 'edge', id }).title

  it('is the one in the cut list and the wiring table', () => {
    const doc = cabled()
    expect(doc.wires.map((w) => title(doc, w.id))).toEqual(['C1.Black-1', 'C1.Red', 'C1.drain', 'W1', 'W2'])
    const cut = new Map(computeCutList(doc).map((row) => [row.sourceId, row.ref]))
    const loose = doc.wires.filter((w) => !w.cableId)
    for (const { id } of loose) expect(title(doc, id)).toBe(cut.get(id))
    // The wiring table has the loose wires in this order, then the cores.
    const conductors = wiringTable(doc).rows.map((row) => (row.conductor as { text: string }).text)
    expect(conductors.slice(loose.length)).toEqual(doc.wires.slice(0, 3).map((w) => title(doc, w.id)))
    expect(conductors.slice(0, loose.length).map((text) => text.split('.')[0])).toEqual(loose.map((w) => title(doc, w.id)))
  })

  it('has no number for a wire of a cable that is gone', () => {
    const doc = cabled()
    doc.cables = []
    expect(title(doc, doc.wires[0].id)).toBe('Wire')
  })

  it('is the same in the list of what a segment carries', () => {
    const doc = cabled()
    const seg = doc.segments.find((s) => doc.wireRoutes.filter((r) => r.path.includes(s.id)).length > 3)!
    const html = renderToStaticMarkup(createElement(SegmentInfo, { doc, seg, theme: 'dark', library }))
    const names = [...html.matchAll(/<tr><td>([^<]*)<\/td>/g)].map((m) => m[1])
    const carried = doc.wireRoutes.filter((r) => r.path.includes(seg.id)).map((r) => title(doc, r.wireId))
    expect(names).toEqual(carried)
    expect(names).toEqual(expect.arrayContaining(['C1.drain', 'W1']))
  })
})

describe('lengths in a PLC schematic, where only typed ones count', () => {
  const circuit = (): HarnessDocument => {
    const doc = demoDocument()
    doc.drawing.type = 'circuit'
    return doc
  }
  const segment = (doc: HarnessDocument): string =>
    renderToStaticMarkup(createElement(SegmentInfo, { doc, seg: doc.segments[0], theme: 'dark', library }))
  const wire = (doc: HarnessDocument): string =>
    renderToStaticMarkup(
      createElement(WireEditor, { doc, wire: doc.wires[0], edit: () => {}, viewMode: 'formboard', theme: 'dark', library })
    )

  it('an empty typed length is unknown, not the drawn one', () => {
    expect(segment(demoDocument())).toContain('placeholder="= drawn"')
    const html = segment(circuit())
    expect(html).toContain('placeholder="unknown"')
    expect(html).toContain('prints as a dash')
    expect(segment(demoDocument())).not.toContain('prints as a dash')
  })

  it('a wire takes its length from the route only when all of it is typed', () => {
    expect(wire(demoDocument())).toContain('placeholder="from route"')
    const doc = circuit()
    expect(wire(doc)).toContain('placeholder="unknown"')
    for (const s of doc.segments) s.specifiedLengthMm = 100
    expect(wire(doc)).toContain('placeholder="from route"')
  })

  it('the header gives a segment no drawn length', () => {
    const doc = circuit()
    const id = doc.segments[0].id
    expect(inspectorHeader(demoDocument(), { kind: 'edge', id }).subtitle).toMatch(/^Segment · \d+ mm$/)
    expect(inspectorHeader(doc, { kind: 'edge', id }).subtitle).toBe('Segment')
    doc.segments[0].specifiedLengthMm = 120
    expect(inspectorHeader(doc, { kind: 'edge', id }).subtitle).toBe('Segment · 120 mm')
  })
})

describe('presentSelection', () => {
  it('is empty once something selected is no longer in the document', () => {
    const doc = demoDocument()
    const node = { kind: 'node' as const, id: doc.connectors[0].id }
    const both = { kind: 'multi' as const, count: 2, nodeIds: [node.id], edgeIds: [doc.wires[0].id] }
    expect(presentSelection(doc, node)).toBe(node)
    expect(presentSelection(doc, both)).toBe(both)
    doc.wires.shift()
    expect(presentSelection(doc, both)).toEqual({ kind: 'none' })
    doc.connectors.shift()
    expect(presentSelection(doc, node)).toEqual({ kind: 'none' })
  })
})
