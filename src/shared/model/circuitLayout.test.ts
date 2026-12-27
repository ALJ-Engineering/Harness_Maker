import { describe, it, expect } from 'vitest'
import { cleanCircuitLayout, isCircuit, pruneCircuitLayout } from './circuitLayout'
import { emptyDocument } from './document'
import type { CircuitLayout, HarnessDocument, UnitPlacement } from './schema'

/** One body of each kind that can own a placement, and three splices. */
function doc(): HarnessDocument {
  const d = emptyDocument()
  d.connectors = [{ id: 'c1', designator: 'EX-K1', cavities: [] }]
  d.splices = ['s1', 's2', 's3'].map((id) => ({ id, designator: `EX-${id}`, kind: 'clip' }))
  d.freeTerminals = [{ id: 't1', designator: 'EX-T1', kind: 'ring' }]
  d.cables = [{ id: 'k1', name: 'EX-C1', coreWireIds: [] }]
  return d
}

const place = (over: Partial<UnitPlacement> = {}): UnitPlacement => ({
  ownerId: 'c1',
  unit: 'coil',
  sheetId: 'sh1',
  column: 0,
  row: 0,
  ...over
})

const layout = (over: Partial<CircuitLayout> = {}): CircuitLayout => ({
  rails: [],
  sheets: [{ id: 'sh1' }],
  placements: [],
  ...over
})

const clean = (raw: unknown) => cleanCircuitLayout(doc(), raw)

describe('isCircuit', () => {
  it('is true only for drawing.type circuit', () => {
    const d = emptyDocument()
    expect(isCircuit(d)).toBe(false)
    d.drawing.type = 'formboard'
    expect(isCircuit(d)).toBe(false)
    d.drawing.type = 'circuit'
    expect(isCircuit(d)).toBe(true)
  })
})

describe('cleanCircuitLayout', () => {
  it('keeps a valid layout as it is', () => {
    const full: CircuitLayout = {
      rails: [{ id: 'r1', name: '+24 V', side: 'top', spliceIds: ['s1', 's2'] }],
      sheets: [{ id: 'sh1', title: 'Supply' }, { id: 'sh2' }],
      placements: [
        place(),
        place({ ownerId: 's3', unit: 'self', column: 9, row: 4 }),
        place({ ownerId: 't1', unit: 'self', sheetId: 'sh2' }),
        place({ ownerId: 'k1', unit: 'shield:a', column: 1 })
      ]
    }
    expect(clean(full)).toEqual({ circuit: full, dropped: 0 })
  })

  it('returns nothing and counts nothing for an absent section', () => {
    expect(clean(undefined)).toEqual({ circuit: undefined, dropped: 0 })
  })

  it.each([null, 7, 'x', []])('drops a section that is %j', (raw) => {
    expect(clean(raw)).toEqual({ circuit: undefined, dropped: 1 })
  })

  it.each(['rails', 'sheets', 'placements'])('drops a %s that is not a list', (key) => {
    expect(clean({ ...layout(), [key]: 7 }).dropped).toBe(1)
  })

  it('gives a missing list as empty, without counting it', () => {
    expect(clean({ sheets: [{ id: 'sh1' }] })).toEqual({ circuit: layout(), dropped: 0 })
  })

  it.each([
    ['column below 0', { column: -1 }],
    ['column above 9', { column: 10 }],
    ['fractional column', { column: 1.5 }],
    ['column not a number', { column: '1' }],
    ['row below 0', { row: -1 }],
    ['row above 4', { row: 5 }],
    ['fractional row', { row: 0.5 }],
    ['an owner that does not exist', { ownerId: 'ghost' }],
    ['a sheet that does not exist', { sheetId: 'ghost' }],
    ['an empty unit key', { unit: '' }],
    ['a unit key that is not a string', { unit: 3 }]
  ])('drops a placement with %s', (_, over) => {
    const out = clean(layout({ placements: [place(over as Partial<UnitPlacement>)] }))
    expect(out.circuit!.placements).toEqual([])
    expect(out.dropped).toBe(1)
  })

  it('keeps a placement whose unit key is unknown', () => {
    const p = place({ unit: 'no-such-unit' })
    expect(clean(layout({ placements: [p] }))).toEqual({ circuit: layout({ placements: [p] }), dropped: 0 })
  })

  it('drops a second placement of the same owner and unit, keeping the first', () => {
    const out = clean(layout({ placements: [place(), place({ column: 3 }), place({ unit: 'c1' })] }))
    expect(out.circuit!.placements).toEqual([place(), place({ unit: 'c1' })])
    expect(out.dropped).toBe(1)
  })

  it('gives a splice to the first rail that names it', () => {
    const out = clean(
      layout({
        rails: [
          { id: 'r1', name: 'A', side: 'top', spliceIds: ['s1', 's1'] },
          { id: 'r2', name: 'B', side: 'bottom', spliceIds: ['s1', 's2'] }
        ]
      })
    )
    expect(out.circuit!.rails.map((r) => r.spliceIds)).toEqual([['s1'], ['s2']])
    expect(out.dropped).toBe(2)
  })

  it('drops the placement of a splice that is in a rail', () => {
    const rails: CircuitLayout['rails'] = [{ id: 'r1', name: 'A', side: 'top', spliceIds: ['s1'] }]
    const out = clean(layout({ rails, placements: [place({ ownerId: 's1', unit: 'self' })] }))
    expect(out.circuit!.placements).toEqual([])
    expect(out.dropped).toBe(1)
  })

  it('removes a rail left without splices', () => {
    const out = clean(
      layout({
        rails: [
          { id: 'r1', name: 'A', side: 'top', spliceIds: ['ghost'] },
          { id: 'r2', name: 'B', side: 'top', spliceIds: [] }
        ]
      })
    )
    expect(out.circuit!.rails).toEqual([])
    expect(out.dropped).toBe(2)
  })

  it('keeps the first of two rails with one id, and leaves the splices of the other free', () => {
    const out = clean(
      layout({
        rails: [
          { id: 'r1', name: 'A', side: 'top', spliceIds: ['s1'] },
          { id: 'r1', name: 'B', side: 'bottom', spliceIds: ['s2'] }
        ],
        placements: [place({ ownerId: 's2', unit: 'self' })]
      })
    )
    expect(out.circuit!.rails).toEqual([{ id: 'r1', name: 'A', side: 'top', spliceIds: ['s1'] }])
    expect(out.circuit!.placements).toEqual([place({ ownerId: 's2', unit: 'self' })])
    expect(out.dropped).toBe(1)
  })

  it.each([
    ['not an object', 7],
    ['no id', { name: 'A', side: 'top', spliceIds: ['s1'] }],
    ['no name', { id: 'r', side: 'top', spliceIds: ['s1'] }],
    ['an unknown side', { id: 'r', name: 'A', side: 'left', spliceIds: ['s1'] }],
    ['no splice list', { id: 'r', name: 'A', side: 'top' }]
  ])('drops a rail that is %s', (_, rail) => {
    const out = clean({ ...layout(), rails: [rail] })
    expect(out.circuit!.rails).toEqual([])
    expect(out.dropped).toBe(1)
  })

  it('drops a sheet without an id or with a repeated one, and a title that is not a string', () => {
    const out = clean({ sheets: [{ id: 'sh1', title: 5 }, {}, { id: 'sh1' }, null] })
    expect(out.circuit!.sheets).toEqual([{ id: 'sh1' }])
    expect(out.dropped).toBe(4)
  })

  it('gives no section when nothing is left', () => {
    expect(clean({ rails: [], sheets: [], placements: [] })).toEqual({ circuit: undefined, dropped: 0 })
    expect(clean({ placements: [place()] })).toEqual({ circuit: undefined, dropped: 1 })
  })
})

describe('pruneCircuitLayout', () => {
  it('leaves a clean section as the same object', () => {
    const d = doc()
    const circuit = layout({ placements: [place()] })
    d.circuit = circuit
    pruneCircuitLayout(d)
    expect(d.circuit).toBe(circuit)
  })

  it('drops what no longer holds, and the key once nothing is left', () => {
    const d = doc()
    d.circuit = layout({ placements: [place()] })
    d.connectors = []
    pruneCircuitLayout(d)
    expect(d.circuit).toEqual(layout())

    d.circuit = { rails: [], sheets: [], placements: [] }
    pruneCircuitLayout(d)
    expect('circuit' in d).toBe(false)
  })

  it('adds no key to a document without one', () => {
    const d = doc()
    pruneCircuitLayout(d)
    expect('circuit' in d).toBe(false)
  })
})
