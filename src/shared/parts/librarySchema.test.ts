import { describe, it, expect } from 'vitest'
import {
  LIBRARY_VERSION,
  parseLibraryPart,
  serializeLibraryPart,
  refOf,
  newLibraryPart,
  circuitErrors,
  type LibraryCableCore,
  type LibraryPart
} from './librarySchema'

const housing: LibraryPart = {
  libraryVersion: LIBRARY_VERSION,
  partNumber: 'PN-0001',
  kind: 'connector',
  description: 'Deutsch DT04-2P receptacle',
  manufacturer: 'TE',
  connector: {
    gender: 'male',
    cavities: [
      { position: '1', defaultPin: 'PN-0100', defaultSeal: 'PN-0200' },
      { position: '2', defaultPin: 'PN-0100' }
    ]
  }
}

describe('parseLibraryPart', () => {
  it('round-trips through serialize', () => {
    const r = parseLibraryPart(serializeLibraryPart(housing))
    expect(r).toEqual({ part: housing })
  })

  it('rejects non-JSON and non-objects', () => {
    expect(parseLibraryPart('nope')).toHaveProperty('error')
    expect(parseLibraryPart('[]')).toHaveProperty('error')
    expect(parseLibraryPart('null')).toHaveProperty('error')
  })

  it('requires partNumber, kind and description', () => {
    expect(parseLibraryPart(JSON.stringify({ kind: 'pin', description: 'x' }))).toHaveProperty('error')
    expect(parseLibraryPart(JSON.stringify({ partNumber: 'A', description: 'x' }))).toHaveProperty('error')
    expect(parseLibraryPart(JSON.stringify({ partNumber: 'A', kind: 'pin' }))).toHaveProperty('error')
    expect(parseLibraryPart(JSON.stringify({ partNumber: 'A', kind: 'bogus', description: 'x' }))).toHaveProperty('error')
  })

  it('drops unknown keys and fills libraryVersion', () => {
    const r = parseLibraryPart(JSON.stringify({ partNumber: 'A', kind: 'pin', description: 'x', junk: 1 }))
    expect(r).toEqual({ part: { libraryVersion: LIBRARY_VERSION, partNumber: 'A', kind: 'pin', description: 'x' } })
  })

  it('rejects a connector without cavities, or with duplicate positions', () => {
    const noCav = { ...housing, connector: { gender: 'male' } }
    expect(parseLibraryPart(JSON.stringify(noCav))).toHaveProperty('error')
    const dup = { ...housing, connector: { cavities: [{ position: '1' }, { position: '1' }] } }
    expect(parseLibraryPart(JSON.stringify(dup))).toHaveProperty('error')
  })

  it('rejects a non-string cavity position', () => {
    const bad = { ...housing, connector: { cavities: [{ position: 1 }] } }
    expect(parseLibraryPart(JSON.stringify(bad))).toHaveProperty('error')
  })

  it('drops kind detail that does not belong to the kind', () => {
    const r = parseLibraryPart(JSON.stringify({ partNumber: 'A', kind: 'pin', description: 'x', connector: { cavities: [] } }))
    expect(r).toEqual({ part: { libraryVersion: LIBRARY_VERSION, partNumber: 'A', kind: 'pin', description: 'x' } })
  })

  it('rejects when the file stem does not match the part number', () => {
    expect(parseLibraryPart(serializeLibraryPart(housing), 'PN-0001')).toEqual({ part: housing })
    expect(parseLibraryPart(serializeLibraryPart(housing), 'other')).toHaveProperty('error')
  })

  it('accepts a part number with characters the stem sanitises', () => {
    const p = { ...housing, partNumber: '39-01/3045' }
    expect(parseLibraryPart(serializeLibraryPart(p), '39-01_3045')).toEqual({ part: p })
  })
})

describe('refOf / newLibraryPart', () => {
  it('refOf carries only the three PartRef fields', () => {
    expect(refOf(housing)).toEqual({ partNumber: 'PN-0001', manufacturer: 'TE', description: 'Deutsch DT04-2P receptacle' })
    expect(refOf({ ...housing, manufacturer: undefined })).toEqual({ partNumber: 'PN-0001', description: 'Deutsch DT04-2P receptacle' })
  })
  it('newLibraryPart seeds kind detail for connector/terminal/splice', () => {
    expect(newLibraryPart('connector', 'X').connector).toEqual({ cavities: [] })
    expect(newLibraryPart('terminal', 'X').terminal).toEqual({ kind: 'ring' })
    expect(newLibraryPart('splice', 'X').splice).toEqual({ kind: 'butt' })
    expect(newLibraryPart('seal', 'X')).toEqual({ libraryVersion: LIBRARY_VERSION, partNumber: 'X', kind: 'seal', description: '' })
  })
})

describe('cable block (library 1.1.0)', () => {
  const can: LibraryPart = {
    libraryVersion: LIBRARY_VERSION,
    partNumber: 'MCB-0001',
    kind: 'cable',
    description: 'CAN twisted pair',
    cable: {
      cores: [
        { name: 'CAN_H', color: 'WH', gauge: { value: 0.5, unit: 'mm2' }, pair: 'A' },
        { name: 'CAN_L', color: 'GN', gauge: { value: 0.5, unit: 'mm2' }, pair: 'A' }
      ],
      shield: { drain: true }
    }
  }
  const withCable = (cable: unknown): string => JSON.stringify({ ...can, cable })
  const core: LibraryCableCore = { name: '1', color: 'BK', gauge: { value: 1, unit: 'mm2' } }

  it('is library 1.4.0', () => {
    expect(LIBRARY_VERSION).toBe('1.4.0')
    expect(JSON.parse(serializeLibraryPart(can)).libraryVersion).toBe('1.4.0')
  })
  it('round-trips a CAN cable unchanged', () => {
    expect(parseLibraryPart(serializeLibraryPart(can))).toEqual({ part: can })
  })
  it('keeps stripes and jacketColor', () => {
    const p: LibraryPart = {
      ...can,
      cable: { cores: [{ ...core, stripes: ['YE'] }], jacketColor: 'BK' }
    }
    expect(parseLibraryPart(serializeLibraryPart(p))).toEqual({ part: p })
  })
  it('a cable record with no cable block parses with empty cores', () => {
    const r = parseLibraryPart(JSON.stringify({ libraryVersion: '1.0.0', partNumber: 'MCB-1', kind: 'cable', description: 'old' }))
    expect(r).toEqual({ part: { libraryVersion: LIBRARY_VERSION, partNumber: 'MCB-1', kind: 'cable', description: 'old', cable: { cores: [] } } })
  })
  it('accepts empty cores but rejects non-array cores', () => {
    expect('part' in parseLibraryPart(withCable({ cores: [] }))).toBe(true)
    expect(parseLibraryPart(withCable({ cores: 'x' }))).toEqual({ error: 'cable.cores must be an array' })
  })
  it('shield round-trips: drain false stays, absent stays absent', () => {
    const f: LibraryPart = { ...can, cable: { cores: can.cable!.cores, shield: { drain: false } } }
    expect(parseLibraryPart(serializeLibraryPart(f))).toEqual({ part: f })
    const n: LibraryPart = { ...can, cable: { cores: can.cable!.cores } }
    const r = parseLibraryPart(serializeLibraryPart(n))
    expect('part' in r && r.part.cable && 'shield' in r.part.cable).toBe(false)
  })
  it('rejects duplicate core names', () => {
    expect(parseLibraryPart(withCable({ cores: [core, core] }))).toEqual({ error: 'duplicate core name "1"' })
  })
  it('rejects incomplete cores', () => {
    const msg = { error: 'each core needs a name, a color and a gauge' }
    expect(parseLibraryPart(withCable({ cores: [{ ...core, name: '' }] }))).toEqual(msg)
    expect(parseLibraryPart(withCable({ cores: [{ ...core, color: '' }] }))).toEqual(msg)
    expect(parseLibraryPart(withCable({ cores: [{ ...core, gauge: { value: 1, unit: 'cm' } }] }))).toEqual(msg)
    expect(parseLibraryPart(withCable({ cores: [{ name: 'x', color: 'BK' }] }))).toEqual(msg)
  })
  it('1.0.0 wire record without cable parses as before', () => {
    const w = { libraryVersion: '1.0.0', partNumber: 'W1', kind: 'wire', description: 'w', wire: { gauge: { value: 1, unit: 'mm2' } } }
    expect(parseLibraryPart(JSON.stringify(w))).toEqual({ part: { ...w, libraryVersion: LIBRARY_VERSION } })
  })
  it('newLibraryPart(cable) starts empty and round-trips', () => {
    const p = newLibraryPart('cable', 'MCB-9')
    expect(p.cable).toEqual({ cores: [] })
    expect(parseLibraryPart(serializeLibraryPart(p))).toEqual({ part: p })
  })
})

describe('connector face view (library 1.2.0)', () => {
  const housing = (faceView: unknown): string =>
    JSON.stringify({
      libraryVersion: '1.1.0',
      partNumber: 'H1',
      kind: 'connector',
      description: 'h',
      connector: { cavities: [{ position: '1' }], faceView }
    })
  const fv = (text: string): unknown => {
    const r = parseLibraryPart(text)
    return 'part' in r ? r.part.connector?.faceView : r
  }
  it('round-trips a side and a width', () => {
    expect(fv(housing({ side: 'wire', widthMm: 50 }))).toEqual({ side: 'wire', widthMm: 50 })
    expect(fv(housing({ side: 'mating' }))).toEqual({ side: 'mating' })
  })
  it('drops a face view with no known side — it would print unlabelled', () => {
    expect(fv(housing({ widthMm: 50 }))).toBeUndefined()
    expect(fv(housing({ side: 'front' }))).toBeUndefined()
    expect(fv(housing('wire'))).toBeUndefined()
  })
  it('drops only a bad width', () => {
    expect(fv(housing({ side: 'wire', widthMm: -3 }))).toEqual({ side: 'wire' })
    expect(fv(housing({ side: 'wire', widthMm: '40' }))).toEqual({ side: 'wire' })
  })
  it('an older connector record without one parses as before', () => {
    expect(fv(housing(undefined))).toBeUndefined()
  })
})

describe('connector circuit block (library 1.4.0)', () => {
  const positions = ['A1', 'A2', '11', '12', '14', '21', '22', '23'] // the last three are free
  const coil = { key: 'coil', symbol: 'coil', pins: { '1': 'A1', '2': 'A2' } }
  const c1 = { key: 'c1', symbol: 'changeover', pins: { com: '11', nc: '12', no: '14' } }
  // The example record of the design, §4.2.
  const example = { role: 'other', units: [coil, c1] }
  const record = (circuit: unknown): string =>
    JSON.stringify({
      libraryVersion: LIBRARY_VERSION,
      partNumber: 'EX-RELAY',
      kind: 'connector',
      description: 'relay',
      connector: { cavities: positions.map((position) => ({ position })), circuit }
    })
  const parsed = (circuit: unknown): unknown => {
    const r = parseLibraryPart(record(circuit))
    return 'part' in r ? r.part.connector?.circuit : r
  }

  it('round-trips the design example unchanged', () => {
    const r = parseLibraryPart(record(example))
    if (!('part' in r)) throw new Error(r.error)
    expect(r.part.connector?.circuit).toEqual(example)
    expect(serializeLibraryPart(r.part)).toContain(JSON.stringify(example, null, 2).split('\n').join('\n    '))
    expect(circuitErrors(example, positions)).toEqual([])
  })

  it('round-trips a box unit and unit roles', () => {
    const block = {
      units: [{ key: 'supply', role: 'supply', symbol: 'box', top: ['A1'], bottom: ['A2'], left: ['11'], right: ['12'] }]
    }
    expect(parsed(block)).toEqual(block)
    expect(circuitErrors(block, positions)).toEqual([])
  })

  it('takes a normally closed push button with the pins of nc, and says which one is missing', () => {
    const block = (pins: Record<string, string>, symbol = 'pushbutton-nc') => ({ units: [{ key: 'b', symbol, pins }] })
    const whole = block({ '1': '21', '2': '22' })
    expect(parsed(whole)).toEqual(whole)
    expect(circuitErrors(whole, positions)).toEqual([])
    const said = circuitErrors(block({ '1': '21' }), positions)
    expect(said).toHaveLength(1)
    expect(said).toEqual(circuitErrors(block({ '1': '21' }, 'nc'), positions))
  })

  // [what is wrong, the bad unit, what circuitErrors says about it]
  const badUnits: [string, unknown, string][] = [
    ['not an object', 'x', 'circuit unit #3: not an object'],
    ['no key', { symbol: 'lamp', pins: { '1': '21', '2': '22' } }, 'circuit unit #3: needs a key of letters, digits, _ or -'],
    ['a key with a space', { key: 'a b', symbol: 'box', top: ['21'] }, 'circuit unit #3: needs a key of letters, digits, _ or -'],
    ['the reserved key device', { key: 'device', symbol: 'box', top: ['21'] }, "circuit unit 'device': the key is reserved"],
    ['the reserved key rest', { key: 'rest', symbol: 'box', top: ['21'] }, "circuit unit 'rest': the key is reserved"],
    ['the reserved key self', { key: 'self', symbol: 'box', top: ['21'] }, "circuit unit 'self': the key is reserved"],
    ['a repeated key', { key: 'coil', symbol: 'box', top: ['21'] }, "circuit unit 'coil': duplicate key"],
    ['an unknown symbol', { key: 'u', symbol: 'widget', pins: {} }, "circuit unit 'u': unknown symbol 'widget'"],
    ['a prototype name as symbol', { key: 'u', symbol: 'toString', pins: {} }, "circuit unit 'u': unknown symbol 'toString'"],
    ['an unmapped pin', { key: 'u', symbol: 'lamp', pins: { '1': '21' } }, "circuit unit 'u': pin '2' is not mapped"],
    ['a pin the symbol lacks', { key: 'u', symbol: 'lamp', pins: { '1': '21', '2': '22', '3': '23' } }, "circuit unit 'u': symbol 'lamp' has no pin '3'"],
    ['a pin with no cavity name', { key: 'u', symbol: 'lamp', pins: { '1': '21', '2': 12 } }, "circuit unit 'u': pin '2' is not mapped"],
    ['a missing cavity', { key: 'u', symbol: 'lamp', pins: { '1': '21', '2': '15' } }, "circuit unit 'u': no cavity '15'"],
    ['a cavity of an earlier unit', { key: 'u', symbol: 'lamp', pins: { '1': '21', '2': 'A1' } }, "circuit unit 'u': cavity 'A1' is already used"],
    ['a cavity used twice in the unit', { key: 'u', symbol: 'box', top: ['21'], bottom: ['21'] }, "circuit unit 'u': cavity '21' is already used"],
    ['a box with no cavity', { key: 'u', symbol: 'box', top: [] }, "circuit unit 'u': the box names no cavity"],
    ['a box side that is not a list', { key: 'u', symbol: 'box', top: '21' }, "circuit unit 'u': 'top' is not a list of cavities"]
  ]
  it.each(badUnits)('drops a unit with %s, keeps the others, and reports it', (_what, bad, message) => {
    // After the units it collides with: of two that share, the later one is the bad one.
    const block = { role: 'other', units: [coil, c1, bad] }
    expect(parsed(block)).toEqual({ role: 'other', units: [coil, c1] })
    const r = parseLibraryPart(record(block))
    expect(r).toHaveProperty('part')
    expect(circuitErrors(block, positions)).toEqual([message])
  })

  it('reports a field that a unit does not have, and reads the rest of it', () => {
    const takes = '(it takes top, bottom, left, right)'
    const box = { key: 'u', symbol: 'box', top: ['21'] }
    const cases: [object, object, string[]][] = [
      [{ ...box, botom: ['22'] }, box, [`a box has no field 'botom' ${takes}`]],
      [{ ...box, pins: { '1': '22' }, note: 'x' }, box, [`a box has no field 'pins' ${takes}`, `a box has no field 'note' ${takes}`]],
      [{ ...coil, top: ['21'] }, coil, ["symbol 'coil' has no field 'top' (it takes pins)"]]
    ]
    for (const [given, kept, said] of cases) {
      expect(parsed({ units: [given] })).toEqual({ units: [kept] })
      const { key } = given as { key: string }
      expect(circuitErrors({ units: [given] }, positions)).toEqual(said.map((s) => `circuit unit '${key}': ${s}`))
    }
    // The only side misspelt: the unit is gone, and both are said.
    expect(circuitErrors({ units: [{ key: 'u', symbol: 'box', botom: ['22'] }] }, positions)).toEqual([
      "circuit unit 'u': the box names no cavity",
      `circuit unit 'u': a box has no field 'botom' ${takes}`
    ])
    // Of a symbol that is not known nothing more is.
    expect(circuitErrors({ units: [{ key: 'u', symbol: 'widget', top: ['22'] }] }, positions)).toEqual([
      "circuit unit 'u': unknown symbol 'widget'"
    ])
  })

  it('keeps the earlier of two units that share a cavity', () => {
    const first = { key: 'first', symbol: 'box', top: ['11'] }
    expect(parsed({ units: [first, c1] })).toEqual({ units: [first] })
    expect(circuitErrors({ units: [first, c1] }, positions)).toEqual(["circuit unit 'c1': cavity '11' is already used"])
  })

  it('a dropped unit claims neither its key nor its cavities', () => {
    const bad = { key: 'c1', symbol: 'lamp', pins: { '1': '11', '2': '15' } }
    expect(parsed({ units: [bad, c1] })).toEqual({ units: [c1] })
  })

  it('drops an unknown role and keeps the unit', () => {
    const block = { role: 'nope', units: [{ ...coil, role: 'x' }] }
    expect(parsed(block)).toEqual({ units: [coil] })
    expect(circuitErrors(block, positions)).toEqual(["circuit: unknown role 'nope'", "circuit unit 'coil': unknown role 'x'"])
  })

  it('keeps a block with a valid role or a valid unit, omits it otherwise', () => {
    expect(parsed({ role: 'input', units: [] })).toEqual({ role: 'input', units: [] })
    expect(parsed({ role: 'input', units: 'x' })).toEqual({ role: 'input', units: [] })
    expect(parsed({ units: [] })).toBeUndefined()
    expect(parsed({ role: 'nope', units: [] })).toBeUndefined()
    expect(parsed('x')).toBeUndefined()
    expect(parsed(null)).toBeUndefined()
  })

  it('reports a block or a units list of the wrong shape', () => {
    expect(circuitErrors(undefined, positions)).toEqual([])
    expect(circuitErrors('x', positions)).toEqual(['circuit is not an object'])
    expect(circuitErrors(null, positions)).toEqual(['circuit is not an object'])
    expect(circuitErrors({ role: 'input' }, positions)).toEqual(['circuit: units is not a list'])
  })
})
