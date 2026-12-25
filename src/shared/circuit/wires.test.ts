import { describe, it, expect } from 'vitest'
import type { HarnessDocument, UnitPlacement } from '../model/schema'
import { serializeDocument } from '../model/serialize'
import { circuitFixture } from './fixture'
import { resolveUnits } from './units'
import { classifyWires, effectivePlacements, type WireClass } from './wires'

const connId = (doc: HarnessDocument, designator: string): string =>
  doc.connectors.find((c) => c.designator === designator)!.id

/** Place units as `[designator, unit, sheet number, column, row]`. */
function place(doc: HarnessDocument, cells: [string, string, number, number, number][]): void {
  doc.circuit!.sheets = [{ id: 'sheet-1' }, { id: 'sheet-2' }]
  doc.circuit!.placements = cells.map(([designator, unit, sheet, column, row]) => ({
    ownerId: connId(doc, designator),
    unit,
    sheetId: `sheet-${sheet}`,
    column,
    row
  }))
}

const tally = (classes: Map<string, WireClass>): Partial<Record<WireClass, number>> => {
  const out: Partial<Record<WireClass, number>> = {}
  for (const c of classes.values()) out[c] = (out[c] ?? 0) + 1
  return out
}

describe('classifyWires', () => {
  it('draws only the rail links while nothing is placed', () => {
    const { doc, catalog } = circuitFixture()
    const classes = classifyWires(doc, resolveUnits(doc, catalog))
    expect([...classes.keys()]).toEqual(doc.wires.map((w) => w.id))
    expect(tally(classes)).toEqual({ 'rail-link': 1, 'not-drawn': 32 })
  })

  it('tells rail, same-sheet and cross-sheet wires apart', () => {
    const { doc, catalog } = circuitFixture()
    place(doc, [
      ['Q1', 'main', 1, 0, 0],
      ['K1', 'main', 1, 0, 1],
      ['U1', 'power', 2, 0, 0]
    ])
    const classes = classifyWires(doc, resolveUnits(doc, catalog))
    const of = (from: string): WireClass | undefined =>
      classes.get(doc.wires.find((w) => w.id === from)!.id)
    expect(of('w1')).toBe('rail') // XL1 – Q1:1
    expect(of('w4')).toBe('same-sheet') // Q1:2 – K1:1
    expect(of('w7')).toBe('cross-sheet') // K1:2 – U1:L1
    expect(of('w11')).toBe('not-drawn') // U1:U – M1:U
    expect(tally(classes)).toEqual({ rail: 4, 'same-sheet': 3, 'cross-sheet': 3, 'rail-link': 1, 'not-drawn': 22 })
  })
})

describe('effectivePlacements', () => {
  it('returns the stored placements that resolve', () => {
    const { doc, catalog } = circuitFixture()
    place(doc, [
      ['K1', 'coil', 1, 0, 0],
      ['K1', 'gone', 1, 1, 0]
    ])
    expect(effectivePlacements(doc, resolveUnits(doc, catalog)).map((p) => p.unit)).toEqual(['coil'])
  })

  it('draws one box in the first stored cell when the record is missing, without writing it', () => {
    const { doc } = circuitFixture()
    // Stored out of order: the first cell is the one on the earliest sheet and column.
    place(doc, [
      ['K1', 'coil', 2, 0, 0],
      ['K1', 'aux', 1, 4, 2],
      ['K1', 'main', 1, 2, 3]
    ])
    const before = serializeDocument(doc)
    const out: UnitPlacement[] = effectivePlacements(doc, resolveUnits(doc))
    expect(out).toEqual([{ ownerId: connId(doc, 'K1'), unit: 'device', sheetId: 'sheet-1', column: 2, row: 3 }])
    expect(serializeDocument(doc)).toBe(before)
  })

  it('moves the box left so that it stays on the sheet', () => {
    const { doc } = circuitFixture()
    place(doc, [['K1', 'coil', 1, 9, 4]])
    const units = resolveUnits(doc)
    expect(units.get(connId(doc, 'K1'), 'device')?.cols).toBe(2)
    expect(effectivePlacements(doc, units)).toMatchObject([{ unit: 'device', column: 8, row: 4 }])
  })

  it('keeps a stored box placement as it is', () => {
    const { doc } = circuitFixture()
    place(doc, [
      ['K1', 'device', 2, 3, 1],
      ['K1', 'coil', 1, 0, 0]
    ])
    expect(effectivePlacements(doc, resolveUnits(doc))).toMatchObject([{ unit: 'device', column: 3, row: 1 }])
  })

  it('adds no box for a unit the present record lacks', () => {
    const { doc, catalog } = circuitFixture()
    place(doc, [['K1', 'gone', 1, 0, 0]])
    expect(effectivePlacements(doc, resolveUnits(doc, catalog))).toEqual([])
  })

  it('treats a connector without a part number as missing its record', () => {
    const { doc, catalog } = circuitFixture()
    delete doc.connectors.find((c) => c.designator === 'K1')!.housing
    place(doc, [['K1', 'coil', 1, 0, 0]])
    expect(effectivePlacements(doc, resolveUnits(doc, catalog))).toMatchObject([{ unit: 'device' }])
  })
})
