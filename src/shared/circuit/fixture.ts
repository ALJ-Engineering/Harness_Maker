import type { Endpoint, Gauge, HarnessDocument, Id, Rail, Wire, WireColor } from '../model/schema'
import { emptyDocument } from '../model/document'
import { LibraryCatalog } from '../parts/catalog'
import { newLibraryPart, refOf, type LibraryCircuit, type LibraryPart } from '../parts/librarySchema'
import { planGenerate } from './generate'
import { resolveUnits } from './units'

/**
 * The neutral machine every PLC-schematic test draws: three phases through a
 * breaker, contactor and inverter to a motor, and a 24 V control circuit around
 * a PLC. All ids are fixed, so two builds are identical.
 */

function device(partNumber: string, description: string, positions: string, circuit?: LibraryCircuit): LibraryPart {
  const p = newLibraryPart('connector', partNumber)
  p.description = description
  p.connector = { cavities: positions.split(' ').map((position) => ({ position })) }
  if (circuit) p.connector.circuit = circuit
  return p
}

const threePoles = { in1: '1', in2: '3', in3: '5', out1: '2', out2: '4', out3: '6' }

function libraryParts(): LibraryPart[] {
  const cable = newLibraryPart('cable', 'EX-CABLE')
  cable.description = '4G1.5 shielded motor cable'
  cable.cable = {
    cores: ['BK', 'BN', 'GY', 'GNYE'].map((color, i) => ({
      name: String(i + 1),
      color,
      gauge: { value: 1.5, unit: 'mm2' }
    })),
    shield: { drain: true }
  }
  return [
    device('EX-BREAKER', '3-pole circuit breaker', '1 2 3 4 5 6', {
      units: [{ key: 'main', role: 'supply', symbol: 'breaker3', pins: threePoles }]
    }),
    device('EX-CONTACTOR', '3-pole contactor', 'A1 A2 1 2 3 4 5 6 13 14', {
      units: [
        { key: 'coil', symbol: 'coil', pins: { '1': 'A1', '2': 'A2' } },
        { key: 'main', role: 'supply', symbol: 'contact3', pins: threePoles },
        { key: 'aux', symbol: 'no', pins: { '1': '13', '2': '14' } }
      ]
    }),
    device('EX-INVERTER', 'Frequency inverter', 'L1 L2 L3 PE U V W PE2 24V DI1 COM', {
      units: [
        { key: 'power', role: 'supply', symbol: 'box', top: ['L1', 'L2', 'L3', 'PE'], bottom: ['U', 'V', 'W', 'PE2'] },
        { key: 'ctrl', symbol: 'box', top: ['24V', 'DI1'], bottom: ['COM'] }
      ]
    }),
    device('EX-MOTOR', '3-phase motor', 'U V W PE', {
      units: [{ key: 'motor', role: 'supply', symbol: 'motor3', pins: { u: 'U', v: 'V', w: 'W', pe: 'PE' } }]
    }),
    device('EX-PLC', 'Logic controller', '24V 0V I1 I2 I3 1L Q1 2L Q2', {
      units: [
        { key: 'supply', role: 'supply', symbol: 'box', top: ['24V'], bottom: ['0V'] },
        { key: 'i1', role: 'input', symbol: 'plc-input', pins: { in: 'I1' } },
        { key: 'i2', role: 'input', symbol: 'plc-input', pins: { in: 'I2' } },
        { key: 'i3', role: 'input', symbol: 'plc-input', pins: { in: 'I3' } },
        { key: 'q1', role: 'output', symbol: 'no', pins: { '1': '1L', '2': 'Q1' } },
        { key: 'q2', role: 'output', symbol: 'no', pins: { '1': '2L', '2': 'Q2' } }
      ]
    }),
    device('EX-BUTTON', 'Push button', '13 14', {
      units: [{ key: 'b', symbol: 'pushbutton', pins: { '1': '13', '2': '14' } }]
    }),
    device('EX-SENSOR', '3-wire proximity sensor', '1 3 4', {
      units: [{ key: 's', symbol: 'sensor3', pins: { plus: '1', minus: '3', out: '4' } }]
    }),
    // No symbol block: drawn as a plain box.
    device('EX-LAMP', 'Indicator lamp', '1 2'),
    cable
  ]
}

/** Designator and part number of each device, in document order. */
const DEVICES: [string, string][] = [
  ['Q1', 'EX-BREAKER'],
  ['K1', 'EX-CONTACTOR'],
  ['U1', 'EX-INVERTER'],
  ['M1', 'EX-MOTOR'],
  ['A1', 'EX-PLC'],
  ['S1', 'EX-BUTTON'],
  ['B1', 'EX-SENSOR'],
  ['H1', 'EX-LAMP']
]

const RAILS: [string, Rail['side'], string[]][] = [
  ['L1', 'top', ['XL1']],
  ['L2', 'top', ['XL2']],
  ['L3', 'top', ['XL3']],
  ['+24 V', 'top', ['XP1', 'XP2']],
  ['PE', 'bottom', ['XPE']],
  ['0 V', 'bottom', ['XM1']]
]

type Style = [color: WireColor, gauge: Gauge]
const awg = (base: string, value: number): Style => [{ base }, { value, unit: 'AWG' }]
const L1 = awg('BN', 14)
const L2 = awg('BK', 14)
const L3 = awg('GY', 14)
const PE = awg('GNYE', 14)
const P24 = awg('RD', 18)
const M24 = awg('BU', 18)
const SIGNAL = awg('WH', 18)
const core = (base: string): Style => [{ base }, { value: 1.5, unit: 'mm2' }]

/** `XL1` is a splice, `Q1:1` a device terminal, `CBL1:shield:a` a shield end. */
const WIRES: [string, string, Style][] = [
  ['XL1', 'Q1:1', L1],
  ['XL2', 'Q1:3', L2],
  ['XL3', 'Q1:5', L3],
  ['Q1:2', 'K1:1', L1],
  ['Q1:4', 'K1:3', L2],
  ['Q1:6', 'K1:5', L3],
  ['K1:2', 'U1:L1', L1],
  ['K1:4', 'U1:L2', L2],
  ['K1:6', 'U1:L3', L3],
  ['XPE', 'U1:PE', PE],
  // The four cores of CBL1, then its drain.
  ['U1:U', 'M1:U', core('BK')],
  ['U1:V', 'M1:V', core('BN')],
  ['U1:W', 'M1:W', core('GY')],
  ['U1:PE2', 'M1:PE', core('GNYE')],
  ['CBL1:shield:a', 'U1:PE2', [{ base: 'BK' }, { value: 0.5, unit: 'mm2' }]],
  ['XP1', 'XP2', awg('RD', 14)],
  ['XP1', 'A1:24V', P24],
  ['A1:0V', 'XM1', M24],
  ['XP2', 'S1:13', P24],
  ['S1:14', 'A1:I1', SIGNAL],
  ['XP2', 'K1:13', P24],
  ['K1:14', 'H1:1', SIGNAL],
  ['XP2', 'U1:24V', P24],
  ['U1:COM', 'XM1', M24],
  ['XP1', 'A1:1L', P24],
  ['A1:Q1', 'K1:A1', SIGNAL],
  ['K1:A2', 'XM1', M24],
  ['XP1', 'A1:2L', P24],
  ['A1:Q2', 'U1:DI1', SIGNAL],
  ['H1:2', 'XM1', M24],
  ['XP2', 'B1:1', P24],
  ['B1:3', 'XM1', M24],
  ['B1:4', 'A1:I2', SIGNAL]
]

/** Where `CBL1`'s cores and drain sit in `WIRES`. */
const CORES = [10, 11, 12, 13]
const DRAIN = 14

const spliceId = (designator: string): Id => `splice-${designator}`

function endpoint(text: string): Endpoint {
  const [owner, terminal, end] = text.split(':')
  if (terminal === undefined) return { type: 'splice', spliceId: spliceId(owner) }
  if (terminal === 'shield') return { type: 'shield', cableId: `cable-${owner}`, end: end as 'a' | 'b' }
  return { type: 'cavity', cavityId: `cav-${owner}-${terminal}` }
}

export function circuitFixture(): { doc: HarnessDocument; parts: LibraryPart[]; catalog: LibraryCatalog } {
  const parts = libraryParts()
  const catalog = new LibraryCatalog(parts)
  const doc = emptyDocument()

  doc.connectors = DEVICES.map(([designator, partNumber]) => {
    const part = catalog.part(partNumber)!
    return {
      id: `conn-${designator}`,
      designator,
      housing: refOf(part),
      cavities: part.connector!.cavities.map(({ position }) => ({
        id: `cav-${designator}-${position}`,
        position,
        status: 'populated' as const
      }))
    }
  })
  doc.splices = RAILS.flatMap(([, , names]) => names).map((designator) => ({
    id: spliceId(designator),
    designator,
    kind: 'clip' as const
  }))
  doc.wires = WIRES.map(([a, b, [color, gauge]], i): Wire => ({
    id: `w${i + 1}`,
    ends: [endpoint(a), endpoint(b)],
    color: { ...color },
    gauge: { ...gauge }
  }))

  for (const i of [...CORES, DRAIN]) doc.wires[i].cableId = 'cable-CBL1'
  CORES.forEach((i, n) => (doc.wires[i].coreName = String(n + 1)))
  doc.cables = [
    {
      id: 'cable-CBL1',
      name: 'CBL1',
      part: refOf(catalog.part('EX-CABLE')!),
      coreWireIds: CORES.map((i) => doc.wires[i].id),
      shield: { present: true, drainWireId: doc.wires[DRAIN].id }
    }
  ]

  doc.drawing.type = 'circuit'
  doc.circuit = {
    rails: RAILS.map(([name, side, names], i) => ({
      id: `rail-${i + 1}`,
      name,
      side,
      spliceIds: names.map(spliceId)
    })),
    sheets: [],
    placements: []
  }
  return { doc, parts, catalog }
}

/** The same machine with the sheets and cells that Generate gives it. */
export function generatedFixture(): ReturnType<typeof circuitFixture> {
  const fixture = circuitFixture()
  const edit = planGenerate(fixture.doc, resolveUnits(fixture.doc, fixture.catalog))
  if ('error' in edit) throw new Error(edit.error)
  edit.apply!(fixture.doc)
  return fixture
}
