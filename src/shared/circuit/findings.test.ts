import { describe, it, expect } from 'vitest'
import type { HarnessDocument } from '../model/schema'
import { emptyDocument } from '../model/document'
import { LibraryCatalog } from '../parts/catalog'
import { newLibraryPart, refOf, type LibraryCircuit, type LibraryPart } from '../parts/librarySchema'
import { runDrc } from '../drc'
import { drawingFindings } from '../print/drawingFindings'
import { wiringTable } from '../print/tableData'
import { planUnplace, type CircuitEdit } from './edit'
import { circuitFindings } from './findings'
import { circuitFixture } from './fixture'
import { planGenerate } from './generate'
import { layoutCircuit, type CircuitResult } from './layout'
import { resolveUnits } from './units'

interface Drawing {
  doc: HarnessDocument
  parts: LibraryPart[]
}

function run(doc: HarnessDocument, edit: CircuitEdit): void {
  if ('error' in edit) throw new Error(edit.error)
  edit.apply?.(doc)
}

/** The fixture with its generated layout. Every call builds it anew, so a test may change it. */
function generated(): Drawing {
  const { doc, parts, catalog } = circuitFixture()
  run(doc, planGenerate(doc, resolveUnits(doc, catalog)))
  return { doc, parts }
}

const circuitOf = (parts: LibraryPart[], partNumber: string): LibraryCircuit =>
  parts.find((p) => p.partNumber === partNumber)!.connector!.circuit!
const layout = ({ doc, parts }: Drawing): CircuitResult => layoutCircuit(doc, new LibraryCatalog(parts))
/** `error rail-split: …`, in order. */
const linesOf = (doc: HarnessDocument, result: CircuitResult): string[] =>
  circuitFindings(doc, result).map((f) => `${f.severity} ${f.ruleId.replace('circuit-', '')}: ${f.message}`)
const lines = (drawing: Drawing): string[] => linesOf(drawing.doc, layout(drawing))
const refs = (drawing: Drawing): string[] =>
  circuitFindings(drawing.doc, layout(drawing)).map((f) => f.refs.map((r) => `${r.kind} ${r.id}`).join(', '))

/** The wire between two ends given by their ids: `splice-XP1`, `cav-K1-A1`. */
const wireAt = (doc: HarnessDocument, a: string, b: string): number =>
  doc.wires.findIndex((w) => w.ends.map((e) => ('spliceId' in e ? e.spliceId : 'cavityId' in e ? e.cavityId : '')).join() === `${a},${b}`)

describe('circuitFindings, one fault each', () => {
  it('says nothing about the generated fixture', () => {
    expect(lines(generated())).toEqual([])
  })

  it('circuit-rail-split: a rail whose splices no wire connects', () => {
    const d = generated()
    d.doc.wires.splice(wireAt(d.doc, 'splice-XP1', 'splice-XP2'), 1)
    expect(lines(d)).toEqual(['error rail-split: Rail +24 V is drawn as one line, but no wire connects its 2 parts: XP1; XP2'])
    expect(refs(d)).toEqual(['splice splice-XP1, splice splice-XP2'])
    // A third splice on one of the parts, and two without a wire.
    for (const name of ['XP3', 'XP4', 'XP5']) {
      d.doc.splices.push({ id: `splice-${name}`, designator: name, kind: 'clip' })
      d.doc.circuit!.rails.find((r) => r.name === '+24 V')!.spliceIds.push(`splice-${name}`)
    }
    const [link] = circuitFixture().doc.wires.filter((w) => w.id === 'w16')
    d.doc.wires.push({ ...link, ends: [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'splice', spliceId: 'splice-XP3' }] })
    expect(lines(d)).toEqual([
      'error rail-split: Rail +24 V is drawn as one line, but no wire connects its 4 parts: XP1, XP3; XP2; XP4; XP5'
    ])
  })

  it('circuit-rail-split: not when the connection goes over a terminal', () => {
    const d = generated()
    const link = d.doc.wires[wireAt(d.doc, 'splice-XP1', 'splice-XP2')]
    link.ends[1] = { type: 'cavity', cavityId: 'cav-S1-13' }
    expect(lines(d)).toEqual([])
  })

  it('circuit-rails-joined: two rails on one net', () => {
    const d = generated()
    const link = d.doc.wires[wireAt(d.doc, 'splice-XP1', 'splice-XP2')]
    d.doc.wires.push({ ...link, id: 'short', ends: [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'splice', spliceId: 'splice-XM1' }] })
    expect(lines(d)).toEqual(['error rails-joined: Rails +24 V and 0 V are connected to each other: XP1, XP2 and XM1 are on one net'])
    expect(refs(d)).toEqual(['splice splice-XP1, splice splice-XP2, splice splice-XM1'])
  })

  it('circuit-wire-not-drawn and circuit-unit-not-placed: a unit without a place', () => {
    const d = generated()
    run(d.doc, planUnplace(d.doc, { ownerId: 'conn-K1', unit: 'coil' }))
    expect(lines(d)).toEqual([
      'error wire-not-drawn: Wire W21 A1:Q1 – K1:A1 is not drawn: K1.coil has no place on a sheet',
      'error wire-not-drawn: Wire W22 K1:A2 – XM1 is not drawn: K1.coil has no place on a sheet',
      'warning unit-not-placed: K1.coil has wires, but no place on a sheet'
    ])
    expect(refs(d)).toEqual(['wire w26', 'wire w27', 'connector conn-K1'])
  })

  it('circuit-wire-not-drawn: names both units, one only once, and an end that does not exist', () => {
    const d = generated()
    for (const unit of ['coil', 'main']) run(d.doc, planUnplace(d.doc, { ownerId: 'conn-K1', unit }))
    run(d.doc, planUnplace(d.doc, { ownerId: 'conn-A1', unit: 'q1' }))
    const [a, b, c] = ['cav-K1-A1', 'cav-K1-A2', 'gone'].map((cavityId) => ({ type: 'cavity' as const, cavityId }))
    d.doc.wires.push({ ...d.doc.wires[0], id: 'x1', ends: [a, b] }, { ...d.doc.wires[0], id: 'x2', ends: [a, c] })
    const said = lines(d)
    expect(said).toContain('error wire-not-drawn: Wire W21 A1:Q1 – K1:A1 is not drawn: A1.q1 and K1.coil have no place on a sheet')
    expect(said).toContain('error wire-not-drawn: Wire W29 K1:A1 – K1:A2 is not drawn: K1.coil has no place on a sheet')
    expect(said).toContain('error wire-not-drawn: Wire W30 K1:A1 – ? is not drawn: one of its ends is not in the harness')
  })

  it('circuit-unit-not-placed: not for a unit without wires', () => {
    const d = generated()
    // A1.i3 has none, and was never placed.
    expect(d.doc.circuit!.placements.some((p) => p.unit === 'i3')).toBe(false)
    d.doc.wires.push({ ...d.doc.wires[0], id: 'x1', ends: [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'cavity', cavityId: 'cav-A1-I3' }] })
    expect(lines(d)).toEqual([
      'error wire-not-drawn: Wire W29 XP1 – A1:I3 is not drawn: A1.i3 has no place on a sheet',
      'warning unit-not-placed: A1.i3 has wires, but no place on a sheet'
    ])
  })

  it('circuit-unit-not-placed: says that a unit is too big', () => {
    const d = generated()
    const part = newLibraryPart('connector', 'EX-BIG')
    part.connector = { cavities: Array.from({ length: 64 }, (_, i) => ({ position: String(i + 1) })) }
    d.parts.push(part)
    d.doc.connectors.push({
      id: 'conn-X9',
      designator: 'X9',
      housing: refOf(part),
      cavities: part.connector.cavities.map(({ position }) => ({ id: `cav-X9-${position}`, position, status: 'populated' }))
    })
    d.doc.wires.push({ ...d.doc.wires[0], id: 'x1', ends: [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'cavity', cavityId: 'cav-X9-1' }] })
    expect(lines(d)).toEqual([
      'error wire-not-drawn: Wire W29 XP1 – X9:1 is not drawn: X9.device has no place on a sheet',
      'warning unit-not-placed: X9.device is too big for a sheet: it takes 11 columns and 1 row, and a sheet has 10 and 5'
    ])
  })

  it('circuit-unit-not-placed: a shield has the name it has at the end of its wire', () => {
    const d = generated()
    run(d.doc, planUnplace(d.doc, { ownerId: 'cable-CBL1', unit: 'shield:a' }))
    expect(lines(d)).toEqual([
      'error wire-not-drawn: Wire CBL1 drain CBL1 shield a – U1:PE2 is not drawn: CBL1 shield a has no place on a sheet',
      'warning unit-not-placed: CBL1 shield a has wires, but no place on a sheet'
    ])
    // So it has in what a sheet says about it.
    const { doc } = generated()
    const { sheetId, column, row } = doc.circuit!.placements.find((p) => p.ownerId === 'conn-U1' && p.unit === 'ctrl')!
    Object.assign(doc.circuit!.placements.find((p) => p.unit === 'shield:a')!, { sheetId, column, row })
    const said = lines({ doc, parts: d.parts }).filter((l) => l.includes('CBL1'))
    expect(said).toContain('warning cell-conflict: Sheet 4: CBL1 shield a and U1.ctrl overlap.')
    expect(said.filter((l) => l.includes('shield:'))).toEqual([])
  })

  it('circuit-unknown-unit: a placement of a unit the part does not have', () => {
    const d = generated()
    const { units } = circuitOf(d.parts, 'EX-CONTACTOR')
    units.find((u) => u.key === 'aux')!.key = 'help'
    expect(lines(d)).toEqual([
      'warning unknown-unit: K1: EX-CONTACTOR has no unit aux, so nothing is drawn in its place',
      'error wire-not-drawn: Wire W16 XP2 – K1:13 is not drawn: K1.help has no place on a sheet',
      'error wire-not-drawn: Wire W17 K1:14 – H1:1 is not drawn: K1.help has no place on a sheet',
      'warning unit-not-placed: K1.help has wires, but no place on a sheet'
    ])
    expect(refs(d)[0]).toBe('connector conn-K1')
    // Two of them are one line.
    units.find((u) => u.key === 'main')!.key = 'poles'
    expect(lines(d).filter((l) => l.includes('unknown-unit'))).toEqual([
      'warning unknown-unit: K1: EX-CONTACTOR has no units main and aux, so nothing is drawn in their places'
    ])
  })

  it('circuit-unknown-unit: the shield of a cable that has no wire any more', () => {
    const d = generated()
    d.doc.wires = d.doc.wires.filter((w) => w.id !== 'w15')
    expect(lines(d)).toEqual(['warning unknown-unit: CBL1: shield a has no wire, so nothing is drawn in its place'])
    expect(refs(d)).toEqual(['cable cable-CBL1'])
  })

  it('circuit-unknown-unit: one line per device without a record or a part number', () => {
    const d = generated()
    d.parts = d.parts.filter((p) => p.partNumber !== 'EX-CONTACTOR')
    const unknown = (): string[] => lines(d).filter((l) => l.includes('unknown-unit'))
    expect(unknown()).toEqual([
      'warning unknown-unit: K1: the library has no record of EX-CONTACTOR, so it is drawn as a plain box'
    ])
    delete d.doc.connectors.find((c) => c.designator === 'K1')!.housing
    expect(unknown()).toEqual(['warning unknown-unit: K1: it has no part number, so it is drawn as a plain box'])
  })

  it('circuit-crowded: five rails at the top of one sheet', () => {
    const d = generated()
    d.doc.circuit!.rails.find((r) => r.name === 'PE')!.side = 'top'
    expect(lines(d)).toEqual([
      'warning crowded: Sheet 1: Rail PE has no line here: a sheet has room for 4 rails at the top. Its wires end in arrows.'
    ])
    expect(refs(d)).toEqual(['splice splice-XPE'])
  })

  it('circuit-contact-without-coil: a part of contacts only', () => {
    const d = generated()
    const circuit = circuitOf(d.parts, 'EX-CONTACTOR')
    circuit.units = circuit.units.filter((u) => u.key !== 'coil')
    // The terminals of the coil are now in a box that the part does not define.
    expect(layout(d).units.get('conn-K1', 'rest')?.symbol).toBe('box')
    const said = lines(d).filter((l) => l.includes('contact-without-coil'))
    expect(said).toEqual([
      'warning contact-without-coil: K1: EX-CONTACTOR has contacts but no coil or box, so the drawing cannot say what switches them'
    ])
    // A box can switch them too, as in a logic controller.
    circuit.units.push({ key: 'drive', symbol: 'box', top: ['A1'], bottom: ['A2'] })
    expect(lines(d).filter((l) => l.includes('contact-without-coil'))).toEqual([])
  })

  it.each([
    ['breaker1', 0],
    ['breaker3', 0],
    ['estop', 0],
    ['pushbutton', 0],
    ['pushbutton-nc', 0],
    // A lamp switches nothing.
    ['lamp', 1]
  ] as const)('circuit-contact-without-coil: a contact beside the symbol %s', (symbol, count) => {
    const d = generated()
    const poles = { in1: '1', in2: '3', in3: '5', out1: '2', out2: '4', out3: '6' }
    circuitOf(d.parts, 'EX-CONTACTOR').units = [
      { key: 'main', symbol, pins: symbol === 'breaker3' ? poles : { '1': '1', '2': '2' } },
      { key: 'aux', symbol: 'no', pins: { '1': '13', '2': '14' } }
    ]
    expect(layout(d).units.get('conn-K1', 'main')?.symbol).toBe(symbol)
    expect(lines(d).filter((l) => l.includes('contact-without-coil'))).toHaveLength(count)
  })
})

describe('circuit-wire-number-taken', () => {
  /** The fixture with markers, as `[wire id, text]`. Its wires are w1 to w33, and w11 to w15 are the cores and the drain of CBL1. */
  const marked = (...markers: [string, string][]): Drawing => {
    const d = generated()
    d.doc.labels = markers.map(([wireId, text], i) => ({ id: `l${i}`, target: { type: 'wire', wireId }, kind: 'wireMarker', text, pos: { x: 0, y: 0 } }))
    return d
  }

  it('is a cable that is called like a wire', () => {
    const d = generated()
    d.doc.cables[0].name = 'W7'
    expect(lines(d)).toEqual(['warning wire-number-taken: Cable W7 has the same name as wire W7 (K1:2 – U1:L1).'])
    expect(refs(d)).toEqual(['cable cable-CBL1, wire w7'])
    d.doc.cables[0].name = ' w7 '
    expect(lines(d)).toEqual(['warning wire-number-taken: Cable w7 has the same name as wire W7 (K1:2 – U1:L1).'])
    // There are 28 wires with a number.
    for (const name of ['W', 'W29', 'W07', 'CW7']) {
      d.doc.cables[0].name = name
      expect(lines(d), name).toEqual([])
    }
  })

  it('is a marker with the number of another wire, on a core, a drain or a loose wire', () => {
    const d = marked(['w12', 'W9'], ['w15', ' w9 '], ['w2', 'W9'], ['w1', 'M-101'])
    expect(lines(d)).toEqual([
      'warning wire-number-taken: The marker W9 on CBL1 BN is the number of another wire (K1:6 – U1:L3).',
      'warning wire-number-taken: The marker w9 on CBL1 drain is the number of another wire (K1:6 – U1:L3).',
      'warning wire-number-taken: The marker W9 on W2 is the number of another wire (K1:6 – U1:L3).'
    ])
    expect(refs(d)).toEqual(['wire w12, wire w9', 'wire w15, wire w9', 'wire w2, wire w9'])
    // A core whose cable is gone has no name.
    const lost = marked(['w33', 'W9'])
    lost.doc.wires.find((w) => w.id === 'w33')!.cableId = 'gone'
    expect(lines(lost)).toEqual(['warning wire-number-taken: The marker W9 on B1:4 – A1:I2 is the number of another wire (K1:6 – U1:L3).'])
  })

  it('is one line for each text', () => {
    expect(lines(marked(['w2', 'W9'], ['w2', 'W9 '], ['w2', 'W3']))).toEqual([
      'warning wire-number-taken: The marker W9 on W2 is the number of another wire (K1:6 – U1:L3).',
      'warning wire-number-taken: The marker W3 on W2 is the number of another wire (XL3 – Q1:5).'
    ])
  })

  it('is not a marker with the number of its own wire, nor another kind of label', () => {
    // W11 is not w11, as the cores have no numbers.
    expect(lines(marked(['w2', 'W2'], ['w3', ' w3'], ['w16', 'W11'], ['w12', ''], ['gone', 'W3']))).toEqual([])
    const flag = marked(['w2', 'W9'])
    flag.doc.labels[0].kind = 'flag'
    expect(lines(flag)).toEqual([])
  })

  it('is only for PLC schematics', () => {
    const d = marked(['w2', 'W9'])
    const said = (): string[] => drawingFindings(d.doc, { catalog: new LibraryCatalog(d.parts) }).map((f) => f.ruleId)
    expect(said()).toEqual(['circuit-wire-number-taken'])
    delete d.doc.drawing.type
    expect(said().filter((id) => id.startsWith('circuit-'))).toEqual([])
  })
})

describe('cores that their cable does not list', () => {
  it('circuit-core-not-listed: once for each, on the sheets and in no table', () => {
    const d = generated()
    const [cable] = d.doc.cables
    const [first] = cable.coreWireIds.splice(0, 1)
    const { drainWireId } = cable.shield!
    delete cable.shield!.drainWireId
    const rows = wiringTable(d.doc).rows.map((r) => r.notes).filter((n) => /core|drain/.test(String(n)))
    expect(rows).toHaveLength(3)
    const why = 'says that it is in cable CBL1, which does not list it, so it is not in the wiring table'
    expect(lines(d)).toEqual([
      `error core-not-listed: Wire CBL1 1 U1:U – M1:U ${why}`,
      `error core-not-listed: Wire CBL1 not listed 2 CBL1 shield a – U1:PE2 ${why}`
    ])
    expect(refs(d)).toEqual([`wire ${first}, cable cable-CBL1`, `wire ${drainWireId}, cable cable-CBL1`])
  })

  it('is one line for a cable that is not there, by its id', () => {
    const d = generated()
    d.doc.wires[0].cableId = 'gone'
    expect(lines(d)).toEqual([])
    expect(runDrc(d.doc).filter((f) => f.severity === 'error').map((f) => f.ruleId)).toEqual(['dangling-member'])
  })
})

describe('names that two things have', () => {
  it('circuit-same-name: two cables', () => {
    const d = generated()
    d.doc.cables.push({ id: 'cable-2', name: ' cbl1', coreWireIds: [] })
    expect(lines(d)).toEqual(['warning same-name: 2 cables are called CBL1, so their cores have the same names on the sheets'])
    expect(refs(d)).toEqual(['cable cable-CBL1, cable cable-2'])
    for (const cable of d.doc.cables) cable.name = ''
    expect(lines(d)).toEqual(['warning same-name: 2 cables have no name, so their cores have the same names on the sheets'])
  })

  it('circuit-same-name: two rails', () => {
    const d = generated()
    d.doc.circuit!.rails.find((r) => r.name === '0 V')!.name = '+24 V '
    expect(lines(d)).toEqual(['warning same-name: 2 rails are called +24 V: the one with XP1 and XP2, the one with XM1'])
    expect(refs(d)).toEqual(['splice splice-XP1, splice splice-XP2, splice splice-XM1'])
  })

  it('circuit-rail-without-name: once for each', () => {
    const d = generated()
    for (const rail of d.doc.circuit!.rails.slice(0, 2)) rail.name = ' '
    expect(lines(d)).toEqual([
      'warning rail-without-name: The rail with XL1 has no name on the sheets',
      'warning rail-without-name: The rail with XL2 has no name on the sheets'
    ])
    expect(refs(d)).toEqual(['splice splice-XL1', 'splice splice-XL2'])
  })
})

describe('circuitFindings, a symbol that got wider', () => {
  /** Four terminals on top of A1.supply, three of them new in the library: it now runs into Q1. */
  function widened(): Drawing {
    const d = generated()
    const part = d.parts.find((p) => p.partNumber === 'EX-PLC')!
    const more = ['N1', 'N2', 'N3']
    part.connector!.cavities.push(...more.map((position) => ({ position })))
    const supply = part.connector!.circuit!.units.find((u) => u.key === 'supply')!
    if (supply.symbol === 'box') supply.top!.push(...more)
    return d
  }
  const overlap = 'warning cell-conflict: Sheet 1: A1.supply and Q1.main overlap.'
  const both = (r: CircuitResult): string[] =>
    r.sheets[0].units.map(({ unit }) => `${unit.designator}.${unit.key}`).filter((n) => ['A1.supply', 'Q1.main'].includes(n)).sort()

  it('leaves out the wires in shared places and no others', () => {
    const d = widened()
    const result = layout(d)
    expect(both(result)).toEqual(['A1.supply', 'Q1.main'])
    expect(result.notDrawn.map((n) => [n.from, n.to])).toEqual([['XL2', 'Q1:3']])
    const said = linesOf(d.doc, result)
    expect(said.filter((l) => l.includes('cell-conflict'))).toEqual([overlap])
    expect(said.filter((l) => l.includes('not-drawn'))).toEqual([
      'error wire-not-drawn: Wire W2 XL2 – Q1:3 is not drawn: on sheet 1, Q1:3 is in the same place as A1:N3'
    ])
    expect(circuitFindings(d.doc, result).find((f) => f.ruleId === 'circuit-cell-conflict')!.refs).toEqual([
      { kind: 'connector', id: 'conn-A1' },
      { kind: 'connector', id: 'conn-Q1' }
    ])
  })

  it('draws every wire when the shared places have none', () => {
    const d = widened()
    d.doc.wires.splice(wireAt(d.doc, 'splice-XL2', 'cav-Q1-3'), 1)
    const result = layout(d)
    expect(both(result)).toEqual(['A1.supply', 'Q1.main'])
    expect(result.notDrawn).toEqual([])
    expect(linesOf(d.doc, result).filter((l) => !l.includes(' crowded: '))).toEqual([overlap])
  })
})

describe('circuitFindings, one line per problem', () => {
  it('is a single line when nothing is placed, and none without wires', () => {
    const { doc, catalog } = circuitFixture()
    const none = (d: HarnessDocument): string[] => linesOf(d, layoutCircuit(d, catalog))
    const generate = 'Nothing is placed yet. Press Generate in Document Properties.'
    expect(none(doc)).toEqual([`error wire-not-drawn: ${generate}`])
    // Also with a fault that is a line of its own once there is a layout.
    const split = structuredClone(doc)
    split.wires.splice(wireAt(split, 'splice-XP1', 'splice-XP2'), 1)
    expect(none(split)).toEqual([`error wire-not-drawn: ${generate}`])
    expect(none({ ...doc, wires: [] })).toEqual([])
    expect(none(emptyDocument())).toEqual([])
    // A command line and an agent have no window.
    expect(drawingFindings(doc, { catalog, reader: 'command' }).map((f) => f.message)).toEqual([
      'Nothing is placed yet. Run the circuit-generate operation.'
    ])
  })

  it('has one conflict for a unit off the sheet, and for a junction in the cell of a device', () => {
    const d = generated()
    const at = (unit: string) => d.doc.circuit!.placements.find((p) => p.ownerId === 'conn-U1' && p.unit === unit)!
    at('power').column = 9
    d.doc.splices.push({ id: 'splice-SP1', designator: 'SP1', kind: 'clip' })
    const { sheetId, column, row } = at('ctrl')
    d.doc.circuit!.placements.push({ ownerId: 'splice-SP1', unit: 'self', sheetId, column, row })
    expect(lines(d).filter((l) => /U1\.power|SP1/.test(l))).toEqual([
      'warning cell-conflict: Sheet 1: U1.power runs off the sheet.',
      'warning cell-conflict: Sheet 4: SP1 and U1.ctrl overlap.',
      'warning crowded: Sheet 4: No room for the name of SP1.'
    ])
  })

  it('has every wire that is not drawn once, and everything else a sheet says once', () => {
    // Without the library most of the first sheet lies on top of each other.
    const { doc } = generated()
    const result = layoutCircuit(doc)
    const said = linesOf(doc, result)
    const of = (rule: string): string[] => said.filter((l) => l.split(': ')[0].endsWith(` ${rule}`))
    expect(of('wire-not-drawn')).toHaveLength(result.notDrawn.length)
    for (const { name, from, to } of result.notDrawn)
      expect(said.filter((l) => l.includes(`Wire ${name} ${from} – ${to} is`))).toHaveLength(1)
    expect(of('cell-conflict')).toEqual([
      'warning cell-conflict: Sheet 1: A1.device and Q1.device overlap.',
      'warning cell-conflict: Sheet 1: K1.device and M1.device overlap.'
    ])
    const crowded = result.sheets.flatMap((s) => s.crowded.map((c) => `Sheet ${s.number}: ${c}`))
    const others = crowded.filter((c) => !c.includes('is not drawn') && !c.endsWith('overlap.'))
    expect(others.length).toBeGreaterThan(0)
    expect(of('crowded')).toEqual(others.map((c) => `warning crowded: ${c}`))
    // One line for each device with a symbol. H1 is a plain box with or without its record.
    expect(of('unknown-unit').map((l) => l.split(': ')[1])).toEqual(['Q1', 'K1', 'U1', 'M1', 'A1', 'S1', 'B1'])
    expect(new Set(said).size).toBe(said.length)
  })

  it('has each of three wires once when neither of its arrows has room', () => {
    // All between the same two terminals, 2.5 mm apart: there is no way for a line, and no room for six arrows.
    const part = newLibraryPart('connector', 'EX-BOX')
    part.connector = {
      cavities: [{ position: '1' }, { position: '2' }],
      circuit: { units: [{ key: 'b', symbol: 'box', left: ['1', '2'] }] }
    }
    const doc = emptyDocument()
    doc.drawing.type = 'circuit'
    doc.connectors = [
      {
        id: 'conn-X1',
        designator: 'X1',
        housing: refOf(part),
        cavities: ['1', '2'].map((position) => ({ id: `cav-${position}`, position, status: 'populated' }))
      }
    ]
    doc.wires = ['w1', 'w2', 'w3'].map((id) => ({
      id,
      ends: [{ type: 'cavity', cavityId: 'cav-1' }, { type: 'cavity', cavityId: 'cav-2' }],
      color: { base: 'BK' },
      gauge: { value: 1.5, unit: 'mm2' }
    }))
    const catalog = new LibraryCatalog([part])
    run(doc, planGenerate(doc, resolveUnits(doc, catalog)))
    const result = layoutCircuit(doc, catalog)
    const said = circuitFindings(doc, result).map((f) => `${f.message} ${f.refs.map((r) => r.id).join(' ')}`)
    for (const [id, name] of [['w1', 'W1'], ['w2', 'W2'], ['w3', 'W3']])
      for (const what of ['arrow', `label ${name} BK 1.5 mm²`]) {
        const text = `No room for the ${what} of wire ${name} X1:1 – X1:2.`
        // Both arrows say it, and it is one finding.
        expect(result.sheets[0].crowded.filter((c) => c === text)).toHaveLength(2)
        expect(said.filter((s) => s.includes(text))).toEqual([`Sheet 1: ${text} ${id}`])
      }
    expect(said).toEqual([...new Set(said)])
  })

  it('takes a layout that is already there', () => {
    const d = generated()
    expect(drawingFindings(d.doc, { circuit: layout(d) })).toEqual([])
    expect(drawingFindings(d.doc, {})).toEqual(circuitFindings(d.doc, layoutCircuit(d.doc)))
  })

  it('refers to things that exist', () => {
    const { doc } = generated()
    const ids = new Set([...doc.connectors, ...doc.splices, ...doc.wires, ...doc.cables].map((e) => e.id))
    const findings = circuitFindings(doc, layoutCircuit(doc))
    expect(findings.length).toBeGreaterThan(20)
    for (const f of findings) {
      expect(f.refs.length).toBeGreaterThan(0)
      for (const r of f.refs) expect(ids).toContain(r.id)
    }
  })
})
