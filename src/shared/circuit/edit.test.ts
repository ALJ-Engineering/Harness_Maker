import { describe, it, expect } from 'vitest'
import type { HarnessDocument } from '../model/schema'
import { pruneCircuitLayout } from '../model/circuitLayout'
import { serializeDocument } from '../model/serialize'
import { LibraryCatalog } from '../parts/catalog'
import { newLibraryPart, refOf } from '../parts/librarySchema'
import { circuitFixture } from './fixture'
import {
  planDrawingType,
  planMoveRail,
  planPlace,
  planRail,
  planRailChange,
  planSheet,
  planUnplace,
  type CircuitEdit
} from './edit'
import { resolveUnits } from './units'

function run(doc: HarnessDocument, edit: CircuitEdit): HarnessDocument {
  if ('error' in edit) throw new Error(edit.error)
  expect(edit.apply, edit.summary).toBeDefined()
  const next = structuredClone(doc)
  edit.apply!(next)
  pruneCircuitLayout(next)
  return next
}

const unchanged = (edit: CircuitEdit): void => {
  expect(edit).toHaveProperty('summary')
  expect(edit).not.toHaveProperty('apply')
}

const errorOf = (edit: CircuitEdit): string => ('error' in edit ? edit.error : `accepted: ${edit.summary}`)

const { catalog } = circuitFixture()

function place(doc: HarnessDocument, owner: string, unit: string, sheet: number, column: number, row: number): CircuitEdit {
  return planPlace(doc, resolveUnits(doc, catalog), { ownerId: owner, unit, sheet, column, row })
}

/** The fixture with the coil and the aux contact of K1 on two sheets. */
function placed(): HarnessDocument {
  const doc = run(circuitFixture().doc, place(circuitFixture().doc, 'conn-K1', 'coil', 1, 0, 0))
  return run(doc, place(doc, 'conn-K1', 'aux', 2, 3, 1))
}

const cellsOf = (doc: HarnessDocument) =>
  doc.circuit!.placements.map((p) => [p.unit, doc.circuit!.sheets.findIndex((s) => s.id === p.sheetId) + 1, p.column, p.row])

describe('planDrawingType', () => {
  it('switches there and back without a byte of difference', () => {
    const doc = circuitFixture().doc
    delete doc.drawing.type
    const text = serializeDocument(doc)
    const circuit = run(doc, planDrawingType(doc, 'circuit'))
    expect(circuit.drawing.type).toBe('circuit')
    expect(serializeDocument(run(circuit, planDrawingType(circuit, 'formboard')))).toBe(text)
  })

  it('has nothing to do for the type the document has', () => {
    const doc = circuitFixture().doc
    unchanged(planDrawingType(doc, 'circuit'))
    delete doc.drawing.type
    unchanged(planDrawingType(doc, 'formboard'))
  })
})

describe('planRail', () => {
  const rails = (doc: HarnessDocument) => doc.circuit!.rails.map((r) => [r.name, r.side, r.spliceIds])

  it('replaces a rail of the same name in place', () => {
    const doc = circuitFixture().doc
    const next = run(doc, planRail(doc, { name: 'PE', spliceIds: ['splice-XPE'], side: 'top' }))
    expect(rails(next)[4]).toEqual(['PE', 'top', ['splice-XPE']])
    expect(next.circuit!.rails).toHaveLength(6)
  })

  it('removes a rail given no splices', () => {
    const doc = circuitFixture().doc
    const next = run(doc, planRail(doc, { name: ' PE ', spliceIds: [] }))
    expect(next.circuit!.rails.map((r) => r.name)).toEqual(['L1', 'L2', 'L3', '+24 V', '0 V'])
  })

  it('keeps the side and the id when none is given', () => {
    const doc = run(circuitFixture().doc, planRail(circuitFixture().doc, { name: '+24 V', spliceIds: ['splice-XP1'] }))
    const next = run(doc, planRail(doc, { name: ' PE', spliceIds: ['splice-XPE', 'splice-XP2'] }))
    expect(rails(next)[4]).toEqual(['PE', 'bottom', ['splice-XPE', 'splice-XP2']])
    expect(next.circuit!.rails[4].id).toBe('rail-5')
  })

  it('adds a new rail at the top side', () => {
    const doc = circuitFixture().doc
    delete doc.circuit
    const next = run(doc, planRail(doc, { name: '  24 V  ', spliceIds: ['splice-XP1'] }))
    expect(rails(next)).toEqual([['24 V', 'top', ['splice-XP1']]])
  })

  it('has nothing to do for the rail as it is', () => {
    unchanged(planRail(circuitFixture().doc, { name: '+24 V', spliceIds: ['splice-XP1', 'splice-XP2'] }))
  })

  it('takes the splice off its sheet', () => {
    const doc = circuitFixture().doc
    delete doc.circuit
    const on = run(doc, place(doc, 'splice-XP1', 'self', 1, 0, 0))
    expect(run(on, planRail(on, { name: 'P', spliceIds: ['splice-XP1'] })).circuit!.placements).toEqual([])
  })

  it('refuses what it cannot do', () => {
    const doc = circuitFixture().doc
    const rail = (name: string, spliceIds: string[]) => errorOf(planRail(doc, { name, spliceIds }))
    expect(rail('  ', ['splice-XP1'])).toBe('A rail needs a name.')
    expect(rail('N', ['nope'])).toBe('No splice has the id nope.')
    expect(rail('+24 V', ['splice-XP1', 'splice-XP1'])).toBe('XP1 is listed twice.')
    expect(rail('N', ['splice-XM1'])).toBe('XM1 is already in rail 0 V. Take it out of that rail first.')
    expect(rail('N', [])).toBe('There is no rail named N (rails: L1, L2, L3, +24 V, PE, 0 V).')
    delete doc.circuit
    expect(rail('N', [])).toBe('There is no rail named N (rails: none).')
  })
})

describe('planRailChange', () => {
  const rails = (doc: HarnessDocument) => doc.circuit!.rails.map((r) => [r.name, r.side, r.spliceIds])
  const change = (id: string, c: Parameters<typeof planRailChange>[2]): CircuitEdit =>
    planRailChange(circuitFixture().doc, id, c)

  it('renames a rail in place, and keeps the rest of it', () => {
    const next = run(circuitFixture().doc, change('rail-4', { name: ' 24 V DC ' }))
    expect(rails(next)[3]).toEqual(['24 V DC', 'top', ['splice-XP1', 'splice-XP2']])
    expect(next.circuit!.rails[3].id).toBe('rail-4')
  })

  it('changes the side or the splices alone', () => {
    const doc = circuitFixture().doc
    expect(rails(run(doc, change('rail-4', { side: 'bottom' })))[3]).toEqual(['+24 V', 'bottom', ['splice-XP1', 'splice-XP2']])
    expect(rails(run(doc, change('rail-4', { spliceIds: ['splice-XP2'] })))[3]).toEqual(['+24 V', 'top', ['splice-XP2']])
  })

  it('has nothing to do for what is already so', () => {
    unchanged(change('rail-4', { name: '+24 V', side: 'top' }))
  })

  it('refuses a name in use, a blank one, a splice of another rail and an unknown rail', () => {
    expect(errorOf(change('rail-4', { name: 'PE' }))).toBe('There is already a rail named PE.')
    expect(errorOf(change('rail-4', { name: ' ' }))).toBe('A rail needs a name.')
    expect(errorOf(change('rail-4', { spliceIds: ['splice-XM1'] }))).toBe(
      'XM1 is already in rail 0 V. Take it out of that rail first.'
    )
    expect(errorOf(change('nope', { name: 'N' }))).toBe('This rail is no longer there.')
  })

  it('changes the rail it is given when another one in the file has the same name', () => {
    const doc = circuitFixture().doc
    doc.circuit!.rails[4].name = '+24 V'
    expect(rails(run(doc, planRailChange(doc, 'rail-5', { side: 'top' })))[4]).toEqual(['+24 V', 'top', ['splice-XPE']])
  })
})

describe('planMoveRail', () => {
  const names = (doc: HarnessDocument): string[] => doc.circuit!.rails.map((r) => r.name)

  it('swaps a rail with the next one on its side, and skips those of the other', () => {
    const doc = circuitFixture().doc
    expect(names(run(doc, planMoveRail(doc, 'rail-2', -1)))).toEqual(['L2', 'L1', 'L3', '+24 V', 'PE', '0 V'])
    doc.circuit!.rails[1].side = 'bottom'
    expect(names(run(doc, planMoveRail(doc, 'rail-1', 1)))).toEqual(['L3', 'L2', 'L1', '+24 V', 'PE', '0 V'])
  })

  it('has nothing to do at the end of a side', () => {
    const doc = circuitFixture().doc
    unchanged(planMoveRail(doc, 'rail-1', -1))
    unchanged(planMoveRail(doc, 'rail-4', 1))
    unchanged(planMoveRail(doc, 'rail-5', -1))
  })

  it('refuses a rail that is not there', () => {
    expect(errorOf(planMoveRail(circuitFixture().doc, 'nope', 1))).toBe('This rail is no longer there.')
  })
})

describe('planPlace', () => {
  it('creates the sheet one past the last and moves a placed unit', () => {
    const doc = placed()
    expect(cellsOf(doc)).toEqual([
      ['coil', 1, 0, 0],
      ['aux', 2, 3, 1]
    ])
    const moved = run(doc, place(doc, 'conn-K1', 'coil', 2, 9, 4))
    expect(cellsOf(moved)).toEqual([
      ['coil', 2, 9, 4],
      ['aux', 2, 3, 1]
    ])
    expect(moved.circuit!.sheets).toHaveLength(2)
  })

  it('lets a unit move onto its own cells and does nothing for the same cell', () => {
    const doc = circuitFixture().doc
    const on = run(doc, place(doc, 'conn-U1', 'power', 1, 0, 0))
    unchanged(place(on, 'conn-U1', 'power', 1, 0, 0))
    expect(cellsOf(run(on, place(on, 'conn-U1', 'power', 1, 1, 0)))).toEqual([['power', 1, 1, 0]])
  })

  it('refuses an occupied cell and names what is there', () => {
    const doc = circuitFixture().doc
    const on = run(doc, place(doc, 'conn-U1', 'power', 1, 2, 0))
    expect(errorOf(place(on, 'conn-K1', 'coil', 1, 3, 0))).toBe('U1.power is already there: it takes columns 2 to 3 and row 0.')
    const junction = run(on, place(on, 'cable-CBL1', 'shield:a', 1, 0, 0))
    expect(errorOf(place(junction, 'conn-U1', 'power', 1, 0, 0))).toBe('CBL1.shield:a is already there.')
  })

  it('judges what is occupied by what is drawn', () => {
    const doc = placed()
    doc.circuit!.placements.push({ ownerId: 'conn-S1', unit: 'gone', sheetId: doc.circuit!.sheets[0].id, column: 5, row: 0 })
    expect(cellsOf(run(doc, place(doc, 'conn-Q1', 'main', 1, 5, 0)))).toContainEqual(['main', 1, 5, 0])
  })

  it('refuses a rail splice, an unknown unit and a cell off the sheet', () => {
    const doc = placed()
    expect(errorOf(place(doc, 'splice-XP1', 'self', 1, 5, 0))).toBe('XP1 is in rail +24 V, so it has no cell of its own.')
    expect(errorOf(place(doc, 'conn-K1', 'nope', 1, 5, 0))).toBe('K1 has no unit nope.')
    expect(errorOf(place(doc, 'nobody', 'coil', 1, 5, 0))).toBe('Nothing has the id nobody.')
    for (const [column, row] of [[10, 0], [-1, 0], [0, 5], [0, 0.5]])
      expect(errorOf(place(doc, 'conn-Q1', 'main', 1, column, row))).toBe(
        'Q1.main does not fit there: columns are 0 to 9 and rows 0 to 4.'
      )
    // One column is left there, and column 10 is no column at all.
    expect(errorOf(place(doc, 'conn-U1', 'power', 1, 9, 0))).toBe(
      'U1.power does not fit there: it is 2 columns wide, and the row has 1 left. It can start in columns 0 to 8 and rows 0 to 4.'
    )
    for (const [column, row] of [[10, 0], [9, 5], [-1, 0]])
      expect(errorOf(place(doc, 'conn-U1', 'power', 1, column, row))).toBe(
        'U1.power does not fit there: it takes 2 columns, so it can start in columns 0 to 8 and rows 0 to 4.'
      )
    for (const sheet of [0, 4, 1.5])
      expect(errorOf(place(doc, 'conn-Q1', 'main', sheet, 5, 0))).toBe(`Sheet must be 1 to 3; 3 adds a sheet.`)
  })

  it('says that a high unit has too few rows left', () => {
    const doc = circuitFixture().doc
    const part = newLibraryPart('connector', 'EX-HIGH')
    part.connector = {
      cavities: ['1', '2', '3', '4', '5'].map((position) => ({ position })),
      circuit: { units: [{ key: 'h', symbol: 'box', left: ['1', '2', '3', '4', '5'] }] }
    }
    doc.connectors.push({ id: 'conn-X9', designator: 'X9', housing: refOf(part), cavities: [] })
    const units = resolveUnits(doc, new LibraryCatalog([part]))
    expect(errorOf(planPlace(doc, units, { ownerId: 'conn-X9', unit: 'h', sheet: 1, column: 0, row: 4 }))).toBe(
      'X9.h does not fit there: it is 2 rows high, and the column has 1 left. It can start in columns 0 to 9 and rows 0 to 3.'
    )
  })

  it('refuses a box bigger than a sheet', () => {
    const doc = circuitFixture().doc
    doc.connectors.push({
      id: 'conn-X9',
      designator: 'X9',
      cavities: Array.from({ length: 61 }, (_, i) => ({ id: `x${i}`, position: String(i + 1), status: 'populated' as const }))
    })
    expect(errorOf(place(doc, 'conn-X9', 'device', 1, 0, 0))).toBe(
      'X9.device is too big for a sheet. Divide it into several units in its library record.'
    )
  })
})

describe('planUnplace', () => {
  it('takes off a unit, a device, or everything but the rails', () => {
    const doc = placed()
    expect(cellsOf(run(doc, planUnplace(doc, { ownerId: 'conn-K1', unit: 'coil' })))).toEqual([['aux', 2, 3, 1]])
    const none = run(doc, planUnplace(doc, { ownerId: 'conn-K1' }))
    expect(none.circuit!.placements).toEqual([])
    expect(none.circuit!.sheets).toHaveLength(2)
    const all = run(doc, planUnplace(doc, 'all'))
    expect(all.circuit).toEqual({ rails: doc.circuit!.rails, sheets: [], placements: [] })
  })

  it('has nothing to do for what is not placed, and refuses an unknown id', () => {
    const doc = placed()
    unchanged(planUnplace(doc, { ownerId: 'conn-Q1' }))
    unchanged(planUnplace(doc, { ownerId: 'conn-K1', unit: 'main' }))
    unchanged(planUnplace(circuitFixture().doc, 'all'))
    expect(errorOf(planUnplace(doc, { ownerId: 'nobody' }))).toBe('Nothing has the id nobody.')
  })
})

describe('planSheet', () => {
  const sheets = (doc: HarnessDocument) => doc.circuit!.sheets.map((s) => s.title ?? '-')

  it('titles, clears and moves a sheet', () => {
    let doc = placed()
    doc = run(doc, planSheet(doc, 2, { title: '  Coils ' }))
    expect(sheets(doc)).toEqual(['-', 'Coils'])
    unchanged(planSheet(doc, 2, { title: 'Coils', moveTo: 2 }))
    doc = run(doc, planSheet(doc, 2, { moveTo: 1 }))
    expect(sheets(doc)).toEqual(['Coils', '-'])
    doc = run(doc, planSheet(doc, 1, { title: ' ' }))
    expect(doc.circuit!.sheets[0]).not.toHaveProperty('title')
  })

  it('removes an empty sheet only', () => {
    const doc = placed()
    expect(errorOf(planSheet(doc, 2, { remove: true }))).toBe('Sheet 2 is not empty. Unplace its units first.')
    const empty = run(doc, planUnplace(doc, { ownerId: 'conn-K1' }))
    expect(run(empty, planSheet(empty, 1, { remove: true })).circuit!.sheets).toEqual([empty.circuit!.sheets[1]])
  })

  it('refuses a sheet or a target that is not there', () => {
    const doc = placed()
    expect(errorOf(planSheet(doc, 3, { title: 'x' }))).toBe('There is no sheet 3 (sheets: 1 to 2).')
    expect(errorOf(planSheet(circuitFixture().doc, 1, { title: 'x' }))).toBe('There is no sheet 1 (sheets: none).')
    expect(errorOf(planSheet(doc, 1, { moveTo: 3 }))).toBe('A sheet can only move to 1 to 2.')
    expect(errorOf(planSheet(doc, 1, { remove: true, title: 'x' }))).toBe('A removed sheet takes no title or new place.')
  })
})
