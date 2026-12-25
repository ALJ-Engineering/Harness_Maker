import { describe, it, expect } from 'vitest'
import type { Endpoint, HarnessDocument } from '../model/schema'
import { emptyDocument } from '../model/document'
import { pruneCircuitLayout } from '../model/circuitLayout'
import { LibraryCatalog } from '../parts/catalog'
import { newLibraryPart, refOf } from '../parts/librarySchema'
import { circuitFixture } from './fixture'
import { generateBlocked, planGenerate } from './generate'
import { planPlace, planSheet, planUnplace, type CircuitEdit } from './edit'
import { resolveUnits, type CircuitCatalog } from './units'
import { classifyWires } from './wires'

function run(doc: HarnessDocument, edit: CircuitEdit): HarnessDocument {
  if ('error' in edit) throw new Error(edit.error)
  const next = structuredClone(doc)
  edit.apply?.(next)
  pruneCircuitLayout(next)
  return next
}

const generate = (doc: HarnessDocument, catalog?: CircuitCatalog): CircuitEdit =>
  planGenerate(doc, resolveUnits(doc, catalog))

const summaryOf = (edit: CircuitEdit): string => ('summary' in edit ? edit.summary : edit.error)

/** `A1.i1` → `sheet.column rROW`, by designator, so ids do not matter. */
function cells(doc: HarnessDocument, catalog: CircuitCatalog): Record<string, string> {
  const units = resolveUnits(doc, catalog)
  const sheets = doc.circuit?.sheets ?? []
  return Object.fromEntries(
    (doc.circuit?.placements ?? []).map((p) => {
      const sheet = sheets.findIndex((s) => s.id === p.sheetId) + 1
      return [`${units.get(p.ownerId, p.unit)!.designator}.${p.unit}`, `${sheet}.${p.column} r${p.row}`]
    })
  )
}

const titles = (doc: HarnessDocument): (string | undefined)[] => doc.circuit!.sheets.map((s) => s.title)

const EXPECTED: Record<string, string> = {
  'A1.supply': '1.0 r0',
  'Q1.main': '1.1 r0',
  'K1.main': '1.1 r1',
  'U1.power': '1.2 r0',
  'M1.motor': '1.2 r1',
  'CBL1.shield:a': '1.4 r0',
  'S1.b': '2.0 r0',
  'A1.i1': '2.0 r1',
  'B1.s': '2.1 r0',
  'A1.i2': '2.1 r1',
  'A1.q1': '3.0 r0',
  'K1.coil': '3.0 r1',
  'A1.q2': '3.1 r0',
  'K1.aux': '4.0 r0',
  'U1.ctrl': '4.1 r0',
  'H1.device': '4.2 r0'
}

/** The same machine under other ids: their sort order is reversed. */
function renamed(doc: HarnessDocument): HarnessDocument {
  const text = JSON.stringify(doc)
  const found = [...new Set(text.match(/"(conn-\w+|splice-\w+|w\d+)"/g))].sort()
  const to = new Map(found.map((id, i) => [id, `"id-${String(found.length - i).padStart(3, '0')}"`]))
  return JSON.parse(text.replace(/"(conn-\w+|splice-\w+|w\d+)"/g, (id) => to.get(id)!)) as HarnessDocument
}

/** The same machine with connectors, splices, wires and wire ends in another order. */
function reordered(doc: HarnessDocument, step: number): HarnessDocument {
  const next = structuredClone(doc)
  const shuffle = <T>(list: T[]): T[] =>
    list
      .map((item, i) => ({ item, at: (i * step) % 101 }))
      .sort((a, b) => a.at - b.at)
      .map((x) => x.item)
  next.connectors = shuffle(next.connectors)
  next.splices = shuffle(next.splices)
  next.wires = shuffle(next.wires).map((w, i) => (i % 2 ? { ...w, ends: [w.ends[1], w.ends[0]] } : w))
  return next
}

const withoutRails = (): { doc: HarnessDocument; catalog: LibraryCatalog } => {
  const { doc, catalog } = circuitFixture()
  delete doc.circuit
  return { doc, catalog }
}

/** A supply box, terminal 1 on top and 2 below. */
function supplyBox() {
  const part = newLibraryPart('connector', 'EX-PSU')
  part.connector = {
    cavities: [{ position: '1' }, { position: '2' }],
    circuit: { units: [{ key: 'p', role: 'supply', symbol: 'box', top: ['1'], bottom: ['2'] }] }
  }
  return part
}

/** Adds devices (designator, part number) and wires (`X1`, `S1:14`) to a document. */
function add(doc: HarnessDocument, devices: [string, string][], wires: [string, string][]): HarnessDocument {
  const catalog = new LibraryCatalog([...circuitFixture().parts, supplyBox()])
  const next = structuredClone(doc)
  for (const [designator, partNumber] of devices) {
    const part = catalog.part(partNumber)!
    next.connectors.push({
      id: designator,
      designator,
      housing: refOf(part),
      cavities: part.connector!.cavities.map(({ position }) => ({
        id: `${designator}:${position}`,
        position,
        status: 'populated'
      }))
    })
  }
  const end = (text: string): Endpoint =>
    text.includes(':') ? { type: 'cavity', cavityId: text } : { type: 'splice', spliceId: text }
  const style = circuitFixture().doc.wires[0]
  for (const [a, b] of wires) next.wires.push({ ...style, id: `${a}-${b}`, ends: [end(a), end(b)] })
  return next
}

describe('planGenerate', () => {
  it('lays the fixture out on four sheets, cell for cell', () => {
    const { doc, catalog } = circuitFixture()
    const edit = generate(doc, catalog)
    const done = run(doc, edit)
    expect(titles(done)).toEqual(['Supply', 'Inputs A1', 'Outputs A1', 'Other'])
    expect(cells(done, catalog)).toEqual(EXPECTED)
    expect(summaryOf(edit)).toBe('Placed 16 units, 4 new sheets. Boxes: H1 (EX-LAMP).')

    const counts: Record<string, number> = {}
    for (const c of classifyWires(done, resolveUnits(done, catalog)).values()) counts[c] = (counts[c] ?? 0) + 1
    expect(counts).toEqual({ rail: 16, 'same-sheet': 15, 'cross-sheet': 1, 'rail-link': 1 })
  })

  it('has nothing to do the second time', () => {
    const { doc, catalog } = circuitFixture()
    const second = generate(run(doc, generate(doc, catalog)), catalog)
    expect(second).toEqual({ summary: 'Nothing to place.' })
  })

  it('gives the same cells whatever the ids are', () => {
    const { doc, catalog } = circuitFixture()
    const other = renamed(doc)
    expect(cells(run(other, generate(other, catalog)), catalog)).toEqual(EXPECTED)
  })

  it.each([37, 59, 83, 100])('gives the same cells whatever the array order is (%i)', (step) => {
    const { doc, catalog } = circuitFixture()
    const other = reordered(doc, step)
    expect(cells(run(other, generate(other, catalog)), catalog)).toEqual(EXPECTED)
    // Junctions have many wires each, so here the choice between them shows.
    const bare = withoutRails().doc
    const bareOther = renamed(reordered(bare, step))
    expect(cells(run(bareOther, generate(bareOther, catalog)), catalog)).toEqual(
      cells(run(bare, generate(bare, catalog)), catalog)
    )
  })

  it('only adds what is new and leaves the rest where it is', () => {
    const { doc, catalog } = circuitFixture()
    let done = run(doc, generate(doc, catalog))
    const units = resolveUnits(done, catalog)
    done = run(done, planPlace(done, units, { ownerId: 'conn-K1', unit: 'aux', sheet: 4, column: 7, row: 0 }))
    done = run(done, planSheet(done, 4, { title: 'Signals' }))
    const before = cells(done, catalog)
    const s1 = done.connectors.find((c) => c.designator === 'S1')!
    done.connectors.push({
      id: 'conn-S2',
      designator: 'S2',
      housing: s1.housing,
      cavities: ['13', '14'].map((position) => ({ id: `cav-S2-${position}`, position, status: 'populated' }))
    })
    const wire = done.wires[0]
    done.wires.push(
      { ...wire, id: 's2a', ends: [{ type: 'splice', spliceId: 'splice-XP2' }, { type: 'cavity', cavityId: 'cav-S2-13' }] },
      { ...wire, id: 's2b', ends: [{ type: 'cavity', cavityId: 'cav-S2-14' }, { type: 'cavity', cavityId: 'cav-A1-I3' }] }
    )
    const after = run(done, generate(done, catalog))
    expect(cells(after, catalog)).toEqual({ ...before, 'S2.b': '2.2 r0', 'A1.i3': '2.2 r1' })
    expect(titles(after)).toEqual(['Supply', 'Inputs A1', 'Outputs A1', 'Signals'])
  })

  it('keeps clear of a stored placement that does not resolve', () => {
    const { doc, catalog } = circuitFixture()
    doc.circuit!.sheets = [{ id: 's1', title: 'Other' }]
    doc.circuit!.placements = [
      { ownerId: 'conn-Q1', unit: 'main', sheetId: 's1', column: 1, row: 0 },
      { ownerId: 'cable-CBL1', unit: 'shield:b', sheetId: 's1', column: 0, row: 3 }
    ]
    const done = run(doc, generate(doc, catalog))
    const supply = done.circuit!.placements.find((p) => p.unit === 'supply')
    expect(supply).toMatchObject({ sheetId: 's1', column: 2, row: 0 })
  })

  it('stops when the library no longer describes a placed device', () => {
    const { doc, catalog } = circuitFixture()
    const done = run(doc, generate(doc, catalog))
    const without = new LibraryCatalog(circuitFixture().parts.filter((p) => p.partNumber !== 'EX-CONTACTOR'))
    expect(generate(done, without)).toEqual({
      error:
        'Generate stopped: the library no longer describes K1.aux (EX-CONTACTOR), K1.coil (EX-CONTACTOR), ' +
        'K1.main (EX-CONTACTOR). Restore the record, or unplace K1 first.'
    })
    delete done.connectors.find((c) => c.designator === 'K1')!.housing
    expect(summaryOf(generate(done, catalog))).toContain('K1.coil (no part number)')
  })

  it('places without rails and names the likely ones', () => {
    const { doc, catalog } = withoutRails()
    const edit = generate(doc, catalog)
    expect(run(doc, edit).circuit!.placements.length).toBeGreaterThan(16)
    expect(summaryOf(edit)).toContain('No rails are named. Likely rails: XM1 (5 wires), XP2 (5 wires).')
  })

  it('leaves out a box too big for a sheet and names it', () => {
    const { doc, catalog } = circuitFixture()
    const positions = Array.from({ length: 61 }, (_, i) => String(i + 1))
    doc.connectors.push({
      id: 'conn-X9',
      designator: 'X9',
      cavities: positions.map((position) => ({ id: `cav-X9-${position}`, position, status: 'populated' }))
    })
    doc.wires.push({ ...doc.wires[0], id: 'x9', ends: [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'cavity', cavityId: 'cav-X9-1' }] })
    const edit = generate(doc, catalog)
    expect(cells(run(doc, edit), catalog)).toEqual(EXPECTED)
    expect(summaryOf(edit)).toContain('Not placed, too big for a sheet: X9.device.')
    expect(generate(run(doc, edit), catalog)).not.toHaveProperty('apply')
  })

  it('still places what a box too big for a sheet feeds', () => {
    const { doc, catalog } = circuitFixture()
    doc.connectors.push({
      id: 'conn-X9',
      designator: 'X9',
      cavities: Array.from({ length: 61 }, (_, i) => ({ id: `x${i}`, position: String(i + 1), status: 'populated' as const }))
    })
    doc.splices.push({ id: 'splice-XJ9', designator: 'XJ9', kind: 'clip' })
    // Cavity 32 is a bottom pin of the box.
    doc.wires.push({ ...doc.wires[0], id: 'x9', ends: [{ type: 'cavity', cavityId: 'x31' }, { type: 'splice', spliceId: 'splice-XJ9' }] })
    expect(cells(run(doc, generate(doc, catalog)), catalog)).toHaveProperty('XJ9.self')
  })

  it('stops a column at five rows and goes on in the next', () => {
    const { doc, catalog } = circuitFixture()
    const button = doc.connectors.find((c) => c.designator === 'S1')!
    doc.connectors = Array.from({ length: 6 }, (_, i) => ({
      id: `conn-S${i + 1}`,
      designator: `S${i + 1}`,
      housing: button.housing,
      cavities: ['13', '14'].map((position) => ({ id: `${i + 1}-${position}`, position, status: 'populated' as const }))
    }))
    doc.cables = []
    const wire = doc.wires[0]
    const pin = (cavityId: string) => ({ type: 'cavity' as const, cavityId })
    doc.wires = [
      { ...wire, id: 'w0', ends: [{ type: 'splice', spliceId: 'splice-XP1' }, pin('1-13')] },
      ...[1, 2, 3, 4, 5].map((i) => ({ ...wire, id: `w${i}`, ends: [pin(`${i}-14`), pin(`${i + 1}-13`)] as typeof wire.ends }))
    ]
    const done = run(doc, generate(doc, catalog))
    expect(cells(done, catalog)).toMatchObject({ 'S1.b': '1.0 r0', 'S5.b': '1.0 r4', 'S6.b': '1.1 r0' })
  })

  it('follows junctions to a device for their sheet, past a dead end', () => {
    const { doc, catalog } = circuitFixture()
    let done = run(doc, generate(doc, catalog))
    // XJ1 has three dead-end junctions and the output A1.q2. Two of them stack
    // with XJ1; the third is left over and sorts before A1.
    const leaves = ['A0a', 'A0b', 'A0c']
    done.splices.push(...['XJ1', ...leaves].map((n) => ({ id: n, designator: n, kind: 'clip' as const })))
    const wire = done.wires[0]
    done.wires.push(
      ...leaves.map((n) => ({
        ...wire,
        id: `to-${n}`,
        ends: [{ type: 'splice' as const, spliceId: 'XJ1' }, { type: 'splice' as const, spliceId: n }] as typeof wire.ends
      })),
      { ...wire, id: 'to-q2', ends: [{ type: 'splice', spliceId: 'XJ1' }, { type: 'cavity', cavityId: 'cav-A1-Q2' }] }
    )
    done = run(done, generate(done, catalog))
    const title = (id: string): string | undefined => {
      const at = done.circuit!.placements.find((p) => p.ownerId === id)!.sheetId
      return done.circuit!.sheets.find((s) => s.id === at)!.title
    }
    expect(['XJ1', ...leaves].map(title)).toEqual(Array(4).fill('Outputs A1'))
  })

  it('keeps a junction where it was started, outside inputs and outputs', () => {
    const empty = emptyDocument()
    empty.splices = ['XL', 'X1'].map((n) => ({ id: n, designator: n, kind: 'clip' as const }))
    empty.circuit = { rails: [{ id: 'r', name: 'L', side: 'top', spliceIds: ['XL'] }], sheets: [], placements: [] }
    const doc = add(
      empty,
      [['PS1', 'EX-PSU'], ['PS2', 'EX-PSU']],
      [['XL', 'X1'], ['X1', 'PS1:1'], ['X1', 'PS2:1']]
    )
    const catalog = new LibraryCatalog([supplyBox()])
    expect(cells(run(doc, generate(doc, catalog)), catalog)).toEqual({
      'X1.self': '1.0 r0',
      'PS1.p': '1.1 r0',
      'PS2.p': '1.2 r0'
    })
  })

  it('puts a junction after the channels in an input group', () => {
    const empty = emptyDocument()
    empty.splices = ['XL', 'X1'].map((n) => ({ id: n, designator: n, kind: 'clip' as const }))
    empty.circuit = { rails: [{ id: 'r', name: 'L', side: 'top', spliceIds: ['XL'] }], sheets: [], placements: [] }
    const doc = add(
      empty,
      [['A1', 'EX-PLC'], ['S1', 'EX-BUTTON']],
      [['XL', 'X1'], ['X1', 'S1:14'], ['S1:14', 'A1:I1']]
    )
    const { catalog } = circuitFixture()
    expect(cells(run(doc, generate(doc, catalog)), catalog)).toEqual({
      'S1.b': '1.0 r0',
      'A1.i1': '1.0 r1',
      'X1.self': '1.1 r0'
    })
  })

  it('stacks units through a wide one when it counts a sheet', () => {
    const { doc, catalog } = circuitFixture()
    doc.circuit!.sheets = [{ id: 's1' }]
    // K1.coil is under the second column of U1.power, so it goes with supply:
    // two units each, and supply comes first.
    doc.circuit!.placements = (
      [
        ['conn-U1', 'power', 0, 0],
        ['conn-K1', 'coil', 1, 1],
        ['conn-K1', 'aux', 3, 0],
        ['conn-U1', 'ctrl', 4, 0]
      ] as const
    ).map(([ownerId, unit, column, row]) => ({ ownerId, unit, sheetId: 's1', column, row }))
    const done = run(doc, generate(doc, catalog))
    expect(cells(done, catalog)['A1.supply']).toBe('1.2 r0')
  })

  it('counts a series circuit on a sheet for the group of its stack', () => {
    const { catalog } = circuitFixture()
    const first = add(
      emptyDocument(),
      [['A1', 'EX-PLC'], ['S1', 'EX-BUTTON'], ['S2', 'EX-BUTTON'], ['S3', 'EX-BUTTON']],
      [['S1:14', 'S2:13'], ['S2:14', 'A1:I1'], ['S3:14', 'A1:I2']]
    )
    const done = run(first, generate(first, catalog))
    const more = add(
      done,
      [['S4', 'EX-BUTTON'], ['R1', 'EX-BUTTON'], ['R2', 'EX-BUTTON']],
      [['S4:14', 'A1:I3'], ['R1:14', 'R2:13']]
    )
    const after = run(more, generate(more, catalog))
    expect(titles(after)).toEqual(['Inputs A1', 'Other'])
    expect(cells(after, catalog)).toMatchObject({
      'S4.b': '1.2 r0',
      'A1.i3': '1.2 r1',
      'R1.b': '2.0 r0',
      'R2.b': '2.0 r1'
    })
  })

  it('fills an emptied sheet of the group before adding one', () => {
    const { doc, catalog } = circuitFixture()
    let done = run(doc, generate(doc, catalog))
    const sheets = done.circuit!.sheets
    for (const what of [
      { ownerId: 'conn-S1' },
      { ownerId: 'conn-B1' },
      { ownerId: 'conn-A1', unit: 'i1' },
      { ownerId: 'conn-A1', unit: 'i2' }
    ])
      done = run(done, planUnplace(done, what))
    const again = run(done, generate(done, catalog))
    expect(again.circuit!.sheets).toEqual(sheets)
    expect(cells(again, catalog)).toEqual(EXPECTED)
  })

  it('leaves an empty sheet with another title, or none, alone', () => {
    const { doc, catalog } = circuitFixture()
    doc.circuit!.sheets = [{ id: 'n', title: 'Notes' }, { id: 'u' }]
    const done = run(doc, generate(doc, catalog))
    expect(titles(done)).toEqual(['Notes', undefined, 'Supply', 'Inputs A1', 'Outputs A1', 'Other'])
    expect(done.circuit!.placements.filter((p) => p.sheetId === 'n' || p.sheetId === 'u')).toEqual([])
  })

  it('starts a new sheet of the group when ten columns are full', () => {
    const doc = circuitFixture().doc
    delete doc.circuit
    doc.splices = []
    doc.freeTerminals = []
    doc.cables = []
    doc.connectors = Array.from({ length: 11 }, (_, i) => ({
      id: `c${i}`,
      designator: `H${i + 1}`,
      cavities: [{ id: `p${i}`, position: '1', status: 'populated' as const }]
    }))
    const wire = circuitFixture().doc.wires[0]
    doc.wires = doc.connectors.map((_, i) => ({
      ...wire,
      id: `w${i}`,
      ends: [{ type: 'cavity', cavityId: `p${i}` }, { type: 'cavity', cavityId: `p${(i + 1) % 11}` }]
    }))
    const done = run(doc, generate(doc, new LibraryCatalog([])))
    expect(titles(done)).toEqual(['Other', 'Other'])
    expect(cells(done, new LibraryCatalog([]))).toMatchObject({ 'H10.device': '1.9 r0', 'H11.device': '2.0 r0' })
  })
})

describe('generateBlocked', () => {
  const { parts } = circuitFixture()
  const reason = 'The parts library folder is empty or not loaded yet, so symbols are unknown.'

  it('stops Generate while the folder that is set has no records', () => {
    expect(generateBlocked({ dir: '/lib', parts: [] })).toBe(reason)
    expect(generateBlocked({ dir: '/lib', parts })).toBeNull()
  })

  it('lets it draw plain boxes when no folder is set', () => {
    expect(generateBlocked({ dir: null, parts: [] })).toBeNull()
  })
})
