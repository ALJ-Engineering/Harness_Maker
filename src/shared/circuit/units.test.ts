import { describe, it, expect } from 'vitest'
import type { Connector, HarnessDocument, Id } from '../model/schema'
import { reconcileDocument } from '../model/reconcile'
import { parseDocument, serializeDocument } from '../model/serialize'
import { LibraryCatalog } from '../parts/catalog'
import { cavitiesNotInUnit, parseLibraryPart, serializeLibraryPart, circuitErrors, type LibraryPart } from '../parts/librarySchema'
import { circuitFixture } from './fixture'
import { resolveUnits, type CircuitUnits } from './units'

const ownedBy = (units: CircuitUnits, ownerId: Id) => units.list.filter((u) => u.ownerId === ownerId)
const keys = (units: CircuitUnits, ownerId: Id): string[] => ownedBy(units, ownerId).map((u) => u.key)
const conn = (doc: HarnessDocument, designator: string): Connector =>
  doc.connectors.find((c) => c.designator === designator)!

/** Every cavity id of every connector sits on exactly one pin of one unit. */
function expectEveryCavityOnce(doc: HarnessDocument, units: CircuitUnits): void {
  for (const c of doc.connectors) {
    const onPins = ownedBy(units, c.id)
      .flatMap((u) => u.pins)
      .flatMap((p) => (p.endpoint?.type === 'cavity' ? [p.endpoint.cavityId] : []))
    expect([...onPins].sort(), c.designator).toEqual(c.cavities.map((cav) => cav.id).sort())
  }
}

/** The fixture's parts with one record's circuit units replaced. */
function withUnits(partNumber: string, change: (units: NonNullable<LibraryPart['connector']>) => void) {
  const { doc, parts } = circuitFixture()
  const copy = structuredClone(parts)
  change(copy.find((p) => p.partNumber === partNumber)!.connector!)
  return { doc, catalog: new LibraryCatalog(copy) }
}

describe('circuitFixture', () => {
  it('has 33 wires and nothing to repair', () => {
    const { doc } = circuitFixture()
    expect(doc.wires).toHaveLength(33)
    expect(reconcileDocument(doc).repairs).toEqual([])
  })

  it('is the same on every call and survives a save', () => {
    const text = serializeDocument(circuitFixture().doc)
    expect(serializeDocument(circuitFixture().doc)).toBe(text)
    expect(serializeDocument(parseDocument(text))).toBe(text)
  })

  it('has every pin on a cavity and no leftover unit', () => {
    const { doc, catalog } = circuitFixture()
    const units = resolveUnits(doc, catalog)
    expect(units.list.filter((u) => u.key === 'rest')).toEqual([])
    expect(units.list.flatMap((u) => u.pins).filter((p) => p.endpoint === null)).toEqual([])
  })

  it('has records the library accepts as they are', () => {
    for (const p of circuitFixture().parts) {
      const parsed = parseLibraryPart(serializeLibraryPart(p))
      expect(parsed).toEqual({ part: p })
      const circuit = p.connector?.circuit
      if (circuit) expect(circuitErrors(circuit, p.connector!.cavities.map((c) => c.position))).toEqual([])
    }
  })
})

describe('resolveUnits', () => {
  it('gives each device its record units, in record order', () => {
    const { doc, catalog } = circuitFixture()
    const units = resolveUnits(doc, catalog)
    expect(keys(units, conn(doc, 'K1').id)).toEqual(['coil', 'main', 'aux'])
    expect(ownedBy(units, conn(doc, 'K1').id).map((u) => u.index)).toEqual([0, 1, 2])
    expect(keys(units, conn(doc, 'H1').id)).toEqual(['device'])
    expect(units.missingRecords).toEqual([])
    expect(units.get(conn(doc, 'K1').id, 'aux')?.role).toBe('other')
    expect(units.get(conn(doc, 'K1').id, 'main')?.role).toBe('supply')
  })

  it('lists units by designator, naturally, then by index', () => {
    const { doc, catalog } = circuitFixture()
    conn(doc, 'S1').designator = 'K10'
    const order = resolveUnits(doc, catalog).list.map((u) => `${u.designator}.${u.key}`)
    expect(order.indexOf('K1.aux')).toBeLessThan(order.indexOf('K10.b'))
    expect(order.indexOf('K1.coil')).toBeLessThan(order.indexOf('K1.main'))
  })

  it('puts symbol pins where the symbol table says, labelled with the cavity position', () => {
    const { doc, catalog } = circuitFixture()
    const coil = resolveUnits(doc, catalog).get(conn(doc, 'K1').id, 'coil')!
    expect(coil.pins.map((p) => [p.key, p.label, p.x, p.y, p.dir])).toEqual([
      ['1', 'A1', 20, 7.5, 'up'],
      ['2', 'A2', 20, 30, 'down']
    ])
    expect([coil.cols, coil.rows]).toEqual([1, 1])
  })

  it('spreads box pins three to a column', () => {
    const { doc, catalog } = circuitFixture()
    const power = resolveUnits(doc, catalog).get(conn(doc, 'U1').id, 'power')!
    expect([power.cols, power.rows]).toEqual([2, 1])
    expect(power.pins.map((p) => [p.label, p.x, p.y])).toEqual([
      ['L1', 7.5, 7.5], ['L2', 20, 7.5], ['L3', 32.5, 7.5], ['PE', 60, 7.5],
      ['U', 7.5, 30], ['V', 20, 30], ['W', 32.5, 30], ['PE2', 60, 30]
    ])
  })

  it('puts two pins of a column left and right', () => {
    const { doc, catalog } = circuitFixture()
    const ctrl = resolveUnits(doc, catalog).get(conn(doc, 'U1').id, 'ctrl')!
    expect(ctrl.pins.map((p) => [p.label, p.x])).toEqual([['24V', 7.5], ['DI1', 32.5], ['COM', 20]])
  })

  it('stacks left and right pins four to a row', () => {
    const { doc, catalog } = withUnits('EX-INVERTER', (c) => {
      c.circuit!.units = [
        { key: 'side', symbol: 'box', left: ['L1', 'L2', 'L3', 'PE', 'U'], right: ['V'], bottom: ['W'] }
      ]
    })
    const side = resolveUnits(doc, catalog).get(conn(doc, 'U1').id, 'side')!
    expect([side.cols, side.rows]).toEqual([1, 2])
    expect(side.pins.map((p) => [p.label, p.x, p.y, p.dir])).toEqual([
      ['W', 20, 67.5, 'down'],
      ['L1', 5, 10, 'left'], ['L2', 5, 15, 'left'], ['L3', 5, 20, 'left'], ['PE', 5, 25, 'left'],
      ['U', 5, 47.5, 'left'],
      ['V', 35, 10, 'right']
    ])
  })

  it('draws every connector as one box without a catalog, and names the parts', () => {
    const { doc } = circuitFixture()
    const units = resolveUnits(doc)
    for (const c of doc.connectors) {
      expect(keys(units, c.id), c.designator).toEqual(['device'])
    }
    expectEveryCavityOnce(doc, units)
    expect(units.missingRecords.map((m) => m.designator)).toEqual(
      doc.connectors.map((c) => c.designator)
    )
    const k1 = units.get(conn(doc, 'K1').id, 'device')!
    // Ten cavities in natural order: half on top, half below.
    expect(k1.pins.filter((p) => p.dir === 'up').map((p) => p.label)).toEqual(['1', '2', '3', '4', '5'])
    expect(k1.pins.filter((p) => p.dir === 'down').map((p) => p.label)).toEqual(['6', '13', '14', 'A1', 'A2'])
  })

  it('does not list a connector without a part number as missing', () => {
    const { doc, catalog } = circuitFixture()
    delete conn(doc, 'K1').housing
    const units = resolveUnits(doc, catalog)
    expect(keys(units, conn(doc, 'K1').id)).toEqual(['device'])
    expect(units.missingRecords).toEqual([])
  })

  it('keeps the role of a record that lists no units', () => {
    const { doc, catalog } = withUnits('EX-LAMP', (c) => {
      c.circuit = { role: 'output', units: [] }
    })
    const units = resolveUnits(doc, catalog)
    expect(keys(units, conn(doc, 'H1').id)).toEqual(['device'])
    expect(units.get(conn(doc, 'H1').id, 'device')?.role).toBe('output')
    expect(units.missingRecords).toEqual([])
  })

  it('every cavity is in exactly one unit', () => {
    const { doc, catalog } = circuitFixture()
    expectEveryCavityOnce(doc, resolveUnits(doc, catalog))

    // A record that leaves a cavity out: it goes to `rest`, last, with the block's role.
    const short = withUnits('EX-CONTACTOR', (c) => {
      c.circuit!.role = 'safety'
      c.circuit!.units = c.circuit!.units.filter((u) => u.key !== 'aux')
    })
    const shortUnits = resolveUnits(short.doc, short.catalog)
    expectEveryCavityOnce(short.doc, shortUnits)
    const k1 = conn(short.doc, 'K1').id
    expect(keys(shortUnits, k1)).toEqual(['coil', 'main', 'rest'])
    expect(shortUnits.get(k1, 'rest')?.pins.map((p) => p.label)).toEqual(['13', '14'])
    expect(shortUnits.get(k1, 'rest')?.role).toBe('safety')
    // What `library put` says of a record is what the sheets do with it.
    expect(cavitiesNotInUnit(short.catalog.part('EX-CONTACTOR')!)).toEqual(['13', '14'])
    for (const part of circuitFixture().parts) expect(cavitiesNotInUnit(part), part.partNumber).toEqual([])

    // A record naming a cavity the document does not have: the pin is there, with no endpoint.
    const extra = withUnits('EX-LAMP', (c) => {
      c.circuit = { units: [{ key: 'lamp', symbol: 'lamp', pins: { '1': '1', '2': '9' } }] }
    })
    const extraUnits = resolveUnits(extra.doc, extra.catalog)
    expectEveryCavityOnce(extra.doc, extraUnits)
    const h1 = conn(extra.doc, 'H1').id
    expect(extraUnits.get(h1, 'lamp')?.pins.map((p) => [p.label, p.endpoint !== null])).toEqual([
      ['1', true],
      ['9', false]
    ])
    expect(extraUnits.get(h1, 'rest')?.pins.map((p) => p.label)).toEqual(['2'])

    // A record the parser never saw, naming one cavity twice: the first pin keeps it.
    const reused = withUnits('EX-LAMP', (c) => {
      c.circuit = { units: [{ key: 'lamp', symbol: 'lamp', pins: { '1': '1', '2': '1' } }] }
    })
    expectEveryCavityOnce(reused.doc, resolveUnits(reused.doc, reused.catalog))

    // Two cavities with one position: the record takes the first.
    const twin = circuitFixture()
    conn(twin.doc, 'S1').cavities.push({ id: 'cav-twin', position: '13', status: 'empty' })
    const twinUnits = resolveUnits(twin.doc, twin.catalog)
    expectEveryCavityOnce(twin.doc, twinUnits)
    expect(twinUnits.get(conn(twin.doc, 'S1').id, 'rest')?.pins.map((p) => p.endpoint)).toEqual([
      { type: 'cavity', cavityId: 'cav-twin' }
    ])
  })

  it('every wire end resolves', () => {
    const { doc, catalog } = circuitFixture()
    for (const units of [resolveUnits(doc, catalog), resolveUnits(doc)]) {
      const ends = doc.wires.flatMap((w) => w.ends)
      expect(ends).toHaveLength(66)
      expect(ends.filter((e) => units.at(e) === null)).toEqual([])
    }
  })

  it('resolves a rail splice to its rail, not to a unit', () => {
    const { doc, catalog } = circuitFixture()
    const units = resolveUnits(doc, catalog)
    const xp2 = doc.splices.find((s) => s.designator === 'XP2')!
    const hit = units.at({ type: 'splice', spliceId: xp2.id })
    expect(hit).toMatchObject({ spliceId: xp2.id, rail: { name: '+24 V' } })
    expect(ownedBy(units, xp2.id)).toEqual([])
  })

  it('makes a unit of a splice outside any rail, a free terminal and a used shield end', () => {
    const { doc, catalog } = circuitFixture()
    doc.splices.push({ id: 'sp-1', designator: 'SP1', kind: 'butt' })
    doc.freeTerminals.push(
      { id: 't-1', designator: 'T1', kind: 'ring', landsOn: 'M6 stud' },
      { id: 't-2', designator: 'T2', kind: 'bare' }
    )
    const units = resolveUnits(doc, catalog)
    const cable = doc.cables[0]
    const only = (ownerId: Id) =>
      ownedBy(units, ownerId).map((u) => ({
        key: u.key,
        symbol: u.symbol,
        designator: u.designator,
        pins: u.pins.map((p) => [p.label, p.x, p.y, p.dir])
      }))
    expect(only('sp-1')).toEqual([
      { key: 'self', symbol: 'junction', designator: 'SP1', pins: [['SP1', 20, 20, 'any']] }
    ])
    expect(only('t-1')).toEqual([
      { key: 'self', symbol: 'endmark', designator: 'T1', pins: [['T1 M6 stud', 20, 20, 'any']] }
    ])
    expect(only('t-2')[0].pins).toEqual([['T2', 20, 20, 'any']])
    // Only end `a` of the fixture's shield has a wire.
    expect(only(cable.id)).toEqual([
      { key: 'shield:a', symbol: 'shield', designator: 'CBL1', pins: [['CBL1', 20, 20, 'any']] }
    ])
    expect(units.at({ type: 'shield', cableId: cable.id, end: 'b' })).toBeNull()
  })
})
