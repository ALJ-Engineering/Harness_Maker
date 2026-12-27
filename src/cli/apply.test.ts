import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { circuitFindings } from '@shared/circuit/findings'
import { layoutCircuit } from '@shared/circuit/layout'
import { serializeDocument } from '@shared/model/serialize'
import { newLibraryPart, type LibraryPart } from '@shared/parts/librarySchema'
import { emptyDocument } from '@shared/model/document'
import { wiringTable } from '@shared/print/tableData'
import type { HarnessDocument } from '@shared/model/schema'
import type { LibraryContext } from './session'
import { loadHarness, openLibrary, saveHarness } from './session'
import { applyOps } from './apply'
import { parseOps, type Op } from './ops'
import { showDocument, type ShowCircuit } from './show'
import { full, makeLibrary } from './testLibrary'
import { useHarnessStore } from '../renderer/src/store'

let tmp: string
let lib: LibraryContext
let file: string

const mm05 = { value: 0.5, unit: 'mm2' as const }

function connector(pn: string, positions: string[], pin = 'PIN-1'): LibraryPart {
  const c = full(newLibraryPart('connector', pn))
  c.connector = { cavities: positions.map((position) => ({ position, defaultPin: pin })) }
  return c
}

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'harness-apply-'))
  const wire = full(newLibraryPart('wire', 'W-05'))
  wire.wire = { gauge: mm05 }
  const cable = full(newLibraryPart('cable', 'CAB-2'))
  cable.cable = {
    cores: [
      { name: 'CAN_H', color: 'WH', gauge: mm05, pair: 'A' },
      { name: 'CAN_L', color: 'BU', gauge: mm05, pair: 'A' },
      { name: 'drain', color: 'BK', gauge: { value: 0.35, unit: 'mm2' } }
    ],
    shield: { drain: true }
  }
  const noDs = connector('HSG-NODS', ['1', '2'])
  const wire075 = full(newLibraryPart('wire', 'W-075'))
  wire075.wire = { gauge: { value: 0.75, unit: 'mm2' } }
  const wireGn = full(newLibraryPart('wire', 'W-GN'))
  wireGn.wire = { gauge: mm05, color: 'GN' }
  const wireGnYe = full(newLibraryPart('wire', 'W-GNYE'))
  wireGnYe.wire = { gauge: mm05, color: 'GN/YE' }
  // Shielded, but the record lists no 'drain' core: the drain's gauge/colour are unknown.
  const cabNoDrainCore = full(newLibraryPart('cable', 'CAB-NDC'))
  cabNoDrainCore.cable = {
    cores: [
      { name: 'CAN_H', color: 'WH', gauge: mm05, pair: 'A' },
      { name: 'CAN_L', color: 'BU', gauge: mm05, pair: 'A' }
    ],
    shield: { drain: true }
  }
  const sealed = full(newLibraryPart('connector', 'HSG-S'))
  sealed.connector = {
    cavities: [
      { position: '1', defaultPin: 'PIN-1', defaultSeal: 'SEAL-1' },
      { position: '2' }
    ]
  }
  const cabNoDs = full(newLibraryPart('cable', 'CAB-NODS'))
  cabNoDs.cable = { cores: [{ name: '1', color: 'WH', gauge: mm05 }] }
  lib = await makeLibrary(
    tmp,
    [
      connector('HSG-4', ['1', '2', '3', '4']),
      noDs,
      full(newLibraryPart('pin', 'PIN-1')),
      full(newLibraryPart('splice', 'SPL-1')),
      full(newLibraryPart('terminal', 'RING-1')),
      full(newLibraryPart('plug', 'PLUG-1')),
      full(newLibraryPart('accessory', 'CAP-1')),
      wire,
      wire075,
      wireGn,
      wireGnYe,
      cable,
      cabNoDs,
      cabNoDrainCore,
      full(newLibraryPart('seal', 'SEAL-1')),
      sealed
    ],
    ['HSG-4', 'PIN-1', 'SPL-1', 'RING-1', 'PLUG-1', 'CAP-1', 'W-05', 'W-075', 'W-GN', 'W-GNYE', 'CAB-2', 'SEAL-1', 'CAB-NDC', 'HSG-S']
  )
  file = join(tmp, 'a.harness.json')
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const twoConnectors: Op[] = [
  { op: 'place', kind: 'connector', partNumber: 'HSG-4' },
  { op: 'place', kind: 'connector', partNumber: 'HSG-4' }
]
const gn = (from: string, to: string, extra: Partial<Extract<Op, { op: 'wire' }>> = {}): Op => ({
  op: 'wire',
  from,
  to,
  partNumber: 'W-05',
  color: 'GN',
  ...extra
})

async function create(ops: Op[]) {
  return applyOps(file, ops, lib, { create: true })
}
async function edit(ops: Op[]) {
  return applyOps(file, ops, lib, { create: false })
}
const docOnDisk = async (): Promise<HarnessDocument> => (await loadHarness(file)).doc
const rows = (doc: HarnessDocument) => wiringTable(doc).rows.map((r) => `${r.from} → ${r.to}`)
function errorsOf(r: Awaited<ReturnType<typeof applyOps>>): string[] {
  if (r.ok) throw new Error(`expected a refusal, got ok: ${r.summary.join('; ')}`)
  return r.errors
}
/** A hand-built document saved straight to `file` (as if drawn in the app). */
async function seed(mutate: (d: HarnessDocument) => void): Promise<void> {
  const d = emptyDocument()
  mutate(d)
  await saveHarness(file, d)
}

describe('applyOps — happy path', () => {
  it('places X1/X2 and wires X1:1 → X2:1 GN with a complete wire part', async () => {
    const r = await create([...twoConnectors, gn('X1:1', 'X2:1')])
    expect(r.ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.connectors.map((c) => c.designator)).toEqual(['X1', 'X2'])
    expect(rows(doc)).toEqual(['X1.1 → X2.1'])
    expect(doc.wires[0]).toMatchObject({ gauge: mm05, color: { base: 'GN' }, spec: { partNumber: 'W-05' } })
    expect((await loadHarness(file)).repairs).toEqual([])
  })

  it('never writes drawing.sheetOrigin — the CLI leaves the sheet framed by the planner (spec §1)', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1')])).ok).toBe(true)
    expect((await docOnDisk()).drawing.sheetOrigin).toBeUndefined()
    expect(readFileSync(file, 'utf8')).not.toContain('sheetOrigin')
    // …and an edit of an existing file without one does not add it either.
    expect((await edit([gn('X1:2', 'X2:2')])).ok).toBe(true)
    expect(readFileSync(file, 'utf8')).not.toContain('sheetOrigin')
    expect(useHarnessStore.getState().loadMigrations).toEqual([])
  })

  it('a striped colour, an explicit designator, a splice and a terminal landing on a stud', async () => {
    const r = await create([
      { op: 'place', kind: 'connector', partNumber: 'HSG-4', designator: 'X7' },
      { op: 'place', kind: 'splice', partNumber: 'SPL-1' },
      { op: 'place', kind: 'terminal', partNumber: 'RING-1', landsOn: 'B+ stud' },
      gn('X7:1', 'SP1', { color: 'GN/YE', gauge: mm05 }),
      gn('SP1', 'T1')
    ])
    expect(r.ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.connectors[0].designator).toBe('X7')
    expect(doc.freeTerminals[0]).toMatchObject({ designator: 'T1', landsOn: 'B+ stud', part: { partNumber: 'RING-1' } })
    expect(doc.wires[0].color).toEqual({ base: 'GN', stripes: ['YE'] })
    expect(rows(doc)).toHaveLength(2)
  })

  it('builds a CAN cable with a drain to a cavity', async () => {
    const r = await create([
      ...twoConnectors,
      {
        op: 'cable',
        partNumber: 'CAB-2',
        name: 'CAN-1',
        cores: [
          { core: 'CAN_H', from: 'X1:1', to: 'X2:1' },
          { core: 'CAN_L', from: 'X1:2', to: 'X2:2' }
        ],
        drain: { end: 'a', to: 'X1:3' }
      }
    ])
    expect(r.ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.cables).toHaveLength(1)
    expect(doc.wires.filter((w) => w.cableId === doc.cables[0].id)).toHaveLength(3)
    expect(rows(doc)).toEqual(['X1.1 → X2.1', 'X1.2 → X2.2', 'CAN-1 shield a → X1.3'])
  })

  it('marks cavities empty/plugged, edits and removes a wire by its end pair', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1'), gn('X1:2', 'X2:2')])).ok).toBe(true)
    const r = await edit([
      { op: 'cavity', at: 'X1:4', status: 'empty' },
      { op: 'cavity', at: 'X2:4', status: 'plugged', plugPartNumber: 'PLUG-1' },
      { op: 'set-wire', from: 'X2:1', to: 'X1:1', color: 'RD' },
      { op: 'unwire', from: 'X1:2', to: 'X2:2' }
    ])
    expect(r.ok).toBe(true)
    const doc = await docOnDisk()
    const cav = (d: string, p: string) =>
      doc.connectors.find((c) => c.designator === d)!.cavities.find((c) => c.position === p)!
    expect(cav('X1', '4')).toMatchObject({ status: 'empty' })
    expect(cav('X1', '4').pin).toBeUndefined()
    expect(cav('X2', '4')).toMatchObject({ status: 'plugged', plug: { partNumber: 'PLUG-1' } })
    expect(doc.wires).toHaveLength(1)
    expect(doc.wires[0].color).toEqual({ base: 'RD' })
  })

  it('accessory sets how many of a part a connector carries; count 0 removes it', async () => {
    expect((await create([...twoConnectors, { op: 'accessory', at: 'X2', partNumber: 'CAP-1' }])).ok).toBe(true)
    const acc = async (d: string) => (await docOnDisk()).connectors.find((c) => c.designator === d)!.accessories
    expect(await acc('X2')).toEqual([expect.objectContaining({ partNumber: 'CAP-1' })])
    expect(await acc('X1')).toBeUndefined()
    expect((await edit([{ op: 'accessory', at: 'X2', partNumber: 'CAP-1', count: 2 }])).ok).toBe(true)
    expect((await acc('X2'))?.map((a) => a.partNumber)).toEqual(['CAP-1', 'CAP-1'])
    expect((await edit([{ op: 'accessory', at: 'X2', partNumber: 'CAP-1', count: 0 }])).ok).toBe(true)
    expect(await acc('X2')).toBeUndefined()
  })

  it('accessory refuses a part of another kind, an unknown connector, and removing what is not there', async () => {
    expect((await create(twoConnectors)).ok).toBe(true)
    expect(errorsOf(await edit([{ op: 'accessory', at: 'X1', partNumber: 'PLUG-1' }]))[0]).toMatch(/is a plug, expected accessory/)
    expect(errorsOf(await edit([{ op: 'accessory', at: 'X9', partNumber: 'CAP-1' }]))[0]).toMatch(/no connector 'X9' \(have: X1, X2\)/)
    expect(errorsOf(await edit([{ op: 'accessory', at: 'X1', partNumber: 'CAP-1', count: 0 }]))[0]).toMatch(/X1 has no accessory CAP-1/)
    expect(parseOps([{ op: 'accessory', at: 'X1', partNumber: 'CAP-1', count: 1.5 }])).toMatchObject({ error: expect.stringMatching(/'count' must be a whole number/) })
  })

  it('remove X1 cascades its wires', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1'), gn('X2:2', 'X2:3')])).ok).toBe(true)
    expect((await edit([{ op: 'remove', ref: 'X1' }])).ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.connectors.map((c) => c.designator)).toEqual(['X2'])
    expect(rows(doc)).toEqual(['X2.2 → X2.3'])
    expect(doc.placements).toHaveLength(1)
  })
})

describe('applyOps — all or nothing', () => {
  it('a 7-op batch whose 7th op fails leaves the file byte-identical and names op #7', async () => {
    expect((await create(twoConnectors)).ok).toBe(true)
    const before = readFileSync(file)
    const errors = errorsOf(
      await edit([
        { op: 'place', kind: 'connector', partNumber: 'HSG-4' },
        { op: 'place', kind: 'splice', partNumber: 'SPL-1' },
        gn('X1:1', 'X2:1'),
        gn('X1:2', 'SP1'),
        gn('X3:1', 'SP1'),
        { op: 'cavity', at: 'X3:4', status: 'empty' },
        gn('X1:3', 'X2:9')
      ])
    )
    expect(errors[0]).toMatch(/^op #7 \(wire\): /)
    expect(errors[0]).toContain("X2 has no cavity '9' (positions: 1, 2, 3, 4)")
    expect(readFileSync(file).equals(before)).toBe(true)
    expect(readdirSync(tmp).sort()).toEqual(['a.harness.json', 'lib', 'stub-datasheet.pdf'])
  })

  it('--create with a failing op writes no file at all', async () => {
    errorsOf(await create([...twoConnectors, gn('X1:1', 'X9:1')]))
    expect(existsSync(file)).toBe(false)
  })

  it('every end resolves before any store call: an unknown designator or position is refused, nothing written', async () => {
    expect((await create(twoConnectors)).ok).toBe(true)
    const before = readFileSync(file)
    for (const bad of [gn('X1:1', 'X9:1'), gn('X1:5', 'X2:1'), gn('X1:1', 'SP4'), gn('X1:1', 'NOPE:shield:a')]) {
      const errors = errorsOf(await edit([bad]))
      expect(errors[0]).toMatch(/^op #1 \(wire\): /)
      expect(readFileSync(file).equals(before)).toBe(true)
    }
    const cableErr = errorsOf(
      await edit([
        { op: 'cable', partNumber: 'CAB-2', name: 'CAN-1', cores: [{ core: 'CAN_H', from: 'X1:1', to: 'X2:1' }], drain: { end: 'a', to: 'X3:1' } }
      ])
    )
    expect(cableErr[0]).toContain("no connector 'X3'")
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('refuses to --create over an existing file, and to edit a missing one', async () => {
    expect((await create(twoConnectors)).ok).toBe(true)
    expect(errorsOf(await create([]))[0]).toContain('already exists')
    expect(errorsOf(await applyOps(join(tmp, 'none.harness.json'), [], lib, { create: false }))[0]).toMatch(/cannot read/)
  })
})

describe('applyOps — end references', () => {
  beforeEach(async () => {
    expect((await create(twoConnectors)).ok).toBe(true)
  })
  it('designators are case-sensitive: x1:1 is refused', async () => {
    expect(errorsOf(await edit([gn('x1:1', 'X2:1')]))[0]).toContain("no connector 'x1'")
  })
  it('positions match exactly: X1:01 is refused with the real positions listed', async () => {
    expect(errorsOf(await edit([gn('X1:01', 'X2:1')]))[0]).toBe(
      "op #1 (wire): X1 has no cavity '01' (positions: 1, 2, 3, 4)"
    )
  })
})

describe('applyOps — part rails', () => {
  it('a part whose datasheet file is missing is refused, naming it', async () => {
    const errors = errorsOf(await create([{ op: 'place', kind: 'connector', partNumber: 'HSG-NODS' }]))
    expect(errors).toEqual(['op #1 (place): HSG-NODS: no datasheet file'])
    expect(existsSync(file)).toBe(false)
  })
  it('a part of the wrong kind, or not in the library, is refused', async () => {
    expect(errorsOf(await create([{ op: 'place', kind: 'splice', partNumber: 'HSG-4' }]))[0]).toContain(
      'HSG-4: is a connector, expected splice'
    )
    expect(errorsOf(await create([...twoConnectors, gn('X1:1', 'X2:1', { partNumber: 'W-XX' })]))[0]).toContain(
      'W-XX: not in library'
    )
    expect(
      errorsOf(await create([...twoConnectors, { op: 'cavity', at: 'X1:1', status: 'plugged', plugPartNumber: 'PIN-1' }]))[0]
    ).toContain('PIN-1: is a pin, expected plug')
  })
  it('an explicit gauge that differs from the wire part is refused; an equal one is accepted', async () => {
    const errors = errorsOf(await create([...twoConnectors, gn('X1:1', 'X2:1', { gauge: { value: 0.75, unit: 'mm2' } })]))
    expect(errors[0]).toBe('op #3 (wire): W-05 fixes the gauge at 0.5 mm2; 0.75 mm2 was asked for')
    expect(existsSync(file)).toBe(false)
    expect(errorsOf(await create([...twoConnectors, gn('X1:1', 'X2:1', { gauge: { value: 0.5, unit: 'AWG' } })]))[0]).toContain(
      'fixes the gauge'
    )
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1', { gauge: mm05 })])).ok).toBe(true)
  })
  it('a taken designator is refused', async () => {
    expect(
      errorsOf(await create([...twoConnectors, { op: 'place', kind: 'splice', partNumber: 'SPL-1', designator: 'X2' }]))[0]
    ).toBe("op #3 (place): designator 'X2' is already taken")
  })
})

describe('applyOps — touched existing connectors', () => {
  const handBuilt = (housing: string | undefined, positions: string[], designator = 'X1') => (d: HarnessDocument) => {
    const id = `hb-${designator}`
    d.connectors.push({
      id,
      designator,
      ...(housing ? { housing: { partNumber: housing } } : {}),
      cavities: positions.map((p) => ({ id: `${id}-${p}`, position: p, status: 'populated' as const }))
    })
    d.placements.push({ refId: id, pos: { x: 0, y: 0 }, schematicPos: { x: 0, y: 0 } })
  }

  it('an untouched incomplete connector does not block the batch', async () => {
    await seed(handBuilt(undefined, ['1', '2'], 'X9'))
    const r = await edit([...twoConnectors, gn('X1:1', 'X2:1')])
    expect(r.ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.connectors.map((c) => c.designator)).toEqual(['X9', 'X1', 'X2'])
  })

  it('wiring to a hand-built connector whose cavities differ from its record is refused, listing both', async () => {
    await seed(handBuilt('HSG-4', ['1', '2', '3']))
    const before = readFileSync(file)
    const errors = errorsOf(await edit([{ op: 'place', kind: 'connector', partNumber: 'HSG-4' }, gn('X1:1', 'X2:1')]))
    expect(errors).toEqual([
      'op #2 (wire): X1: cavities [1, 2, 3] do not match library record HSG-4 [1, 2, 3, 4]'
    ])
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('touching a hand-built connector without a housing part, or with an incomplete one, is refused', async () => {
    await seed(handBuilt(undefined, ['1']))
    expect(errorsOf(await edit([{ op: 'cavity', at: 'X1:1', status: 'empty' }]))).toEqual([
      'op #1 (cavity): X1: connector has no housing part number'
    ])
    await seed(handBuilt('HSG-NODS', ['1', '2']))
    expect(errorsOf(await edit([{ op: 'cavity', at: 'X1:1', status: 'empty' }]))).toEqual([
      'op #1 (cavity): X1: housing HSG-NODS: no datasheet file'
    ])
  })

  it('a hand-built connector that matches its complete record can be wired', async () => {
    await seed(handBuilt('HSG-4', ['4', '3', '2', '1']))
    expect((await edit([{ op: 'place', kind: 'connector', partNumber: 'HSG-4' }, gn('X1:1', 'X2:1')])).ok).toBe(true)
  })
})

describe('applyOps — cable members', () => {
  it('set-wire / unwire on a cable core or drain is refused, saying to edit the cable', async () => {
    expect(
      (
        await create([
          ...twoConnectors,
          { op: 'cable', partNumber: 'CAB-2', name: 'CAN-1', cores: [{ core: 'CAN_H', from: 'X1:1', to: 'X2:1' }], drain: { end: 'b', to: 'X2:3' } }
        ])
      ).ok
    ).toBe(true)
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', color: 'RD' }]))).toEqual([
      'op #1 (set-wire): the wire X1:1 → X2:1 is core CAN_H of cable CAN-1; edit the cable (remove CAN-1 and add it again)'
    ])
    expect(errorsOf(await edit([{ op: 'unwire', from: 'X2:3', to: 'CAN-1:shield:b' }]))[0]).toContain('is the drain of cable CAN-1')
    expect((await edit([{ op: 'remove', ref: 'CAN-1' }])).ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.cables).toEqual([])
    expect(doc.wires).toEqual([])
  })
})

describe('applyOps — wire matching and refusals', () => {
  beforeEach(async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1'), gn('X1:1', 'X2:1'), gn('X1:2', 'X2:2')])).ok).toBe(true)
  })
  it('set-wire / unwire refuse zero or several matches', async () => {
    expect(errorsOf(await edit([{ op: 'unwire', from: 'X1:1', to: 'X2:1' }]))[0]).toContain('2 wires')
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:3', to: 'X2:3', color: 'RD' }]))[0]).toContain('no wire')
  })
  it('cavity status on a wired cavity is refused', async () => {
    expect(errorsOf(await edit([{ op: 'cavity', at: 'X1:2', status: 'empty' }]))[0]).toContain('has 1 wire')
  })
})

describe('applyOps — wire colour rail', () => {
  it('wire: a colour-specific record refuses another colour, naming the record and both colours', async () => {
    expect(errorsOf(await create([...twoConnectors, gn('X1:1', 'X2:1', { partNumber: 'W-GN', color: 'WH' })]))).toEqual([
      'op #3 (wire): W-GN is the GN wire; colour WH was asked for'
    ])
    expect(existsSync(file)).toBe(false)
  })
  it('wire: the matching colour is accepted (base compared, case-insensitive)', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1', { partNumber: 'W-GN', color: 'gn' })])).ok).toBe(true)
  })
  it('wire: a striped record colour must match exactly', async () => {
    expect(errorsOf(await create([...twoConnectors, gn('X1:1', 'X2:1', { partNumber: 'W-GNYE', color: 'GN' })]))[0]).toBe(
      'op #3 (wire): W-GNYE is the GN/YE wire; colour GN was asked for'
    )
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1', { partNumber: 'W-GNYE', color: 'GN/YE' })])).ok).toBe(true)
  })
  it('wire: a type record (no wire.color) takes any colour', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1', { color: 'WH' }), gn('X1:2', 'X2:2', { color: 'RD/BK' })])).ok).toBe(true)
  })
  it('set-wire: a new colour against the wire\'s colour-specific record is refused; matching is accepted', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1', { partNumber: 'W-GN' })])).ok).toBe(true)
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', color: 'WH' }]))).toEqual([
      'op #1 (set-wire): W-GN is the GN wire; colour WH was asked for'
    ])
    expect((await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', color: 'GN' }])).ok).toBe(true)
  })
  it('set-wire: a new colour-specific record must match the wire\'s colour (given or existing)', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1', { color: 'WH' })])).ok).toBe(true)
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-GN' }]))).toEqual([
      'op #1 (set-wire): W-GN is the GN wire; colour WH was asked for'
    ])
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-GN', color: 'RD' }]))[0]).toContain(
      'colour RD was asked for'
    )
    expect((await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-GN', color: 'GN' }])).ok).toBe(true)
    expect((await docOnDisk()).wires[0]).toMatchObject({ color: { base: 'GN' }, spec: { partNumber: 'W-GN' } })
  })
  it('set-wire: a type record takes any colour', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1')])).ok).toBe(true)
    expect((await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', color: 'VT' }])).ok).toBe(true)
  })
})

describe('final review — drain core (I3)', () => {
  const canCable = (pn: string): Op => ({
    op: 'cable',
    partNumber: pn,
    name: 'CAN-1',
    cores: [
      { core: 'CAN_H', from: 'X1:1', to: 'X2:1' },
      { core: 'CAN_L', from: 'X1:2', to: 'X2:2' }
    ],
    drain: { end: 'a', to: 'X1:3' }
  })
  it('a drain on a shielded cable record with no drain core is refused; nothing written', async () => {
    expect(errorsOf(await create([...twoConnectors, canCable('CAB-NDC')]))).toEqual([
      "op #3 (cable): CAB-NDC has no 'drain' core — the drain's gauge and colour must come from the datasheet; add a core named 'drain'"
    ])
    expect(existsSync(file)).toBe(false)
  })
  it('the same cable without a drain is accepted', async () => {
    const { drain: _d, ...noDrain } = canCable('CAB-NDC') as Extract<Op, { op: 'cable' }>
    expect((await create([...twoConnectors, noDrain])).ok).toBe(true)
  })
  it('with a drain core the drain takes its gauge and colour from the record', async () => {
    expect((await create([...twoConnectors, canCable('CAB-2')])).ok).toBe(true)
    const drain = (await docOnDisk()).wires.find((w) => w.ends.some((e) => e.type === 'shield'))!
    expect(drain).toMatchObject({ gauge: { value: 0.35, unit: 'mm2' }, color: { base: 'BK' } })
  })
})

describe('final review — cavity populated', () => {
  const sealedPair: Op[] = [
    { op: 'place', kind: 'connector', partNumber: 'HSG-S' },
    { op: 'place', kind: 'connector', partNumber: 'HSG-S' }
  ]
  const cav = async (at: string) => {
    const [d, p] = at.split(':')
    return (await docOnDisk()).connectors.find((c) => c.designator === d)!.cavities.find((c) => c.position === p)!
  }
  it('undoes a mistaken empty: populated, pin and seal re-filled from the housing record, wireable again', async () => {
    expect((await create([...sealedPair, { op: 'cavity', at: 'X1:1', status: 'empty' }])).ok).toBe(true)
    expect(await cav('X1:1')).toEqual(expect.not.objectContaining({ pin: expect.anything() }))
    const r = await edit([{ op: 'cavity', at: 'X1:1', status: 'populated' }, gn('X1:1', 'X2:1')])
    expect(r).toMatchObject({ ok: true, summary: ['cavity X1:1 populated (pin PIN-1, seal SEAL-1)', expect.stringContaining('wired X1:1')] })
    expect(await cav('X1:1')).toMatchObject({ status: 'populated', pin: { partNumber: 'PIN-1' }, seal: { partNumber: 'SEAL-1' } })
  })
  it('undoes a plugged cavity: plug cleared; a position the record gives no defaults stays without pin/seal', async () => {
    expect((await create([...sealedPair, { op: 'cavity', at: 'X1:2', status: 'plugged', plugPartNumber: 'PLUG-1' }])).ok).toBe(true)
    const r = await edit([{ op: 'cavity', at: 'X1:2', status: 'populated' }])
    expect(r).toMatchObject({ ok: true, summary: ['cavity X1:2 populated (no default pin or seal in HSG-S)'] })
    const c = await cav('X1:2')
    expect(c.status).toBe('populated')
    expect(c.plug).toBeUndefined()
    expect(c.pin).toBeUndefined()
    expect(c.seal).toBeUndefined()
  })
  it('an already populated (and wired) cavity is left unchanged; plugPartNumber is refused', async () => {
    expect((await create([...sealedPair, gn('X1:1', 'X2:1')])).ok).toBe(true)
    const before = await cav('X1:1')
    expect(await edit([{ op: 'cavity', at: 'X1:1', status: 'populated' }])).toMatchObject({
      ok: true,
      summary: ['cavity X1:1 already populated (unchanged)']
    })
    expect(await cav('X1:1')).toEqual(before)
    expect(errorsOf(await edit([{ op: 'cavity', at: 'X1:2', status: 'populated', plugPartNumber: 'PLUG-1' }]))).toEqual([
      "op #1 (cavity): plugPartNumber is only for status 'plugged'"
    ])
  })
  it('parseOps accepts populated', () => {
    expect(parseOps([{ op: 'cavity', at: 'X1:1', status: 'populated' }])).toEqual([{ op: 'cavity', at: 'X1:1', status: 'populated' }])
  })
})

describe('final review — a wire end on a cable shield checks the cable record', () => {
  const build = async () =>
    expect(
      (
        await create([
          ...twoConnectors,
          { op: 'cable', partNumber: 'CAB-2', name: 'CAN-1', cores: [{ core: 'CAN_H', from: 'X1:1', to: 'X2:1' }] }
        ])
      ).ok
    ).toBe(true)
  const setCablePart = async (pn: string | undefined) => {
    const d = await docOnDisk()
    if (pn) d.cables[0].part = { partNumber: pn }
    else delete d.cables[0].part
    await saveHarness(file, d)
  }
  it('a complete cable record: the shield wire is accepted', async () => {
    await build()
    expect((await edit([gn('CAN-1:shield:a', 'X1:2')])).ok).toBe(true)
  })
  it('a cable with no part is refused', async () => {
    await build()
    await setCablePart(undefined)
    expect(errorsOf(await edit([gn('CAN-1:shield:a', 'X1:2')]))).toEqual([
      'op #1 (wire): CAN-1:shield:a: cable CAN-1 has no part — complete it with a library cable record before wiring to its shield'
    ])
  })
  it('a cable whose record is incomplete or not a cable is refused, naming it', async () => {
    await build()
    await setCablePart('CAB-NODS')
    expect(errorsOf(await edit([gn('CAN-1:shield:a', 'X1:2')]))).toEqual([
      'op #1 (wire): CAN-1:shield:a: cable CAB-NODS: no datasheet file'
    ])
    await setCablePart('W-05')
    expect(errorsOf(await edit([gn('CAN-1:shield:a', 'X1:2')]))[0]).toContain('W-05: is a wire, expected cable')
  })
})

describe('parseOps', () => {
  it('accepts a well-formed batch', () => {
    const ops = [...twoConnectors, gn('X1:1', 'X2:1', { gauge: mm05 }), { op: 'remove', ref: 'X1' }]
    expect(parseOps(ops)).toEqual(ops)
  })
  it('refuses a non-array, an unknown op, a missing or unknown field, a bad enum or gauge', () => {
    expect(parseOps({})).toEqual({ error: 'the batch must be a JSON array of operations' })
    expect(parseOps([{ op: 'move' }])).toHaveProperty('error', expect.stringMatching(/^op #1: 'op' must be one of/))
    expect(parseOps([{ op: 'wire', from: 'X1:1', to: 'X2:1', color: 'GN' }])).toEqual({ error: "op #1 (wire): missing 'partNumber'" })
    expect(parseOps([{ op: 'wire', from: 'X1:1', to: 'X2:1', color: 'GN', partNumber: 'W', colour: 'RD' }])).toEqual({
      error: "op #1 (wire): unknown field 'colour'"
    })
    expect(parseOps([{ op: 'place', kind: 'housing', partNumber: 'P' }])).toHaveProperty('error', expect.stringContaining("'kind' must be one of"))
    expect(parseOps([gn('a', 'b', { gauge: { value: 0.5, unit: 'mm' } as never })])).toHaveProperty('error', expect.stringContaining("'gauge'"))
    expect(parseOps([{ op: 'cable', partNumber: 'C', name: 'N', cores: [] }])).toHaveProperty('error', expect.stringContaining("'cores'"))
  })
})

const canCore = (from: string, to: string, partNumber = 'CAB-2'): Op => ({
  op: 'cable',
  partNumber,
  name: 'CAN-1',
  cores: [{ core: 'CAN_H', from, to }]
})

/** Hand-built X1 (HSG-4 housing) and X2 with a hand-drawn wire X1:1 → X2:1, saved as if from the app. */
async function seedHandBuilt(x1Positions: string[], cav: Partial<HarnessDocument['connectors'][0]['cavities'][0]> = {}) {
  await seed((d) => {
    d.connectors.push({
      id: 'x1',
      designator: 'X1',
      housing: { partNumber: 'HSG-4' },
      cavities: x1Positions.map((p, i) => ({ id: `x1-${i}`, position: p, status: 'populated' as const, ...cav }))
    })
    d.connectors.push({
      id: 'x2',
      designator: 'X2',
      housing: { partNumber: 'HSG-4' },
      cavities: ['1', '2', '3', '4'].map((p) => ({ id: `x2-${p}`, position: p, status: 'populated' as const }))
    })
    d.splices.push({ id: 'sp', designator: 'SP1', kind: 'butt' })
    d.freeTerminals.push({ id: 'ft', designator: 'T1', kind: 'ring', part: { partNumber: 'MADE-UP-RING' } })
    for (const id of ['x1', 'x2', 'sp', 'ft']) d.placements.push({ refId: id, pos: { x: 0, y: 0 } })
    d.wires.push({ id: 'w1', ends: [{ type: 'cavity', cavityId: 'x1-0' }, { type: 'cavity', cavityId: 'x2-1' }], gauge: mm05, color: { base: 'GY' } })
  })
}

describe('fix round 1 — cavity status', () => {
  beforeEach(async () => {
    expect(
      (await create([...twoConnectors, { op: 'cavity', at: 'X1:4', status: 'empty' }, { op: 'cavity', at: 'X2:4', status: 'plugged', plugPartNumber: 'PLUG-1' }])).ok
    ).toBe(true)
  })
  it('a wire into an empty or plugged cavity is refused', async () => {
    expect(errorsOf(await edit([gn('X1:4', 'X2:1')]))).toEqual(['op #1 (wire): X1:4 is empty; a wire cannot land in it'])
    expect(errorsOf(await edit([gn('X1:1', 'X2:4')]))).toEqual(['op #1 (wire): X2:4 is plugged; a wire cannot land in it'])
  })
  it('a cable core into an empty or plugged cavity is refused', async () => {
    expect(errorsOf(await edit([canCore('X1:4', 'X2:1')]))).toEqual(['op #1 (cable): X1:4 is empty; a wire cannot land in it'])
    expect(errorsOf(await edit([canCore('X1:1', 'X2:4')]))).toEqual(['op #1 (cable): X2:4 is plugged; a wire cannot land in it'])
  })
})

describe('fix round 1 — touched splices, terminals, pins and seals', () => {
  it('a splice with no part, or a terminal with a made-up part, is refused as an end', async () => {
    await seedHandBuilt(['1', '2', '3', '4'])
    expect(errorsOf(await edit([gn('X1:2', 'SP1')]))).toEqual([
      'op #1 (wire): SP1 has no part — complete it with a library splice record before wiring to it'
    ])
    expect(errorsOf(await edit([gn('X1:2', 'T1')]))).toEqual(['op #1 (wire): T1: part MADE-UP-RING: not in library'])
    expect(errorsOf(await edit([canCore('X1:2', 'T1')]))[0]).toContain('MADE-UP-RING: not in library')
  })
  it('a touched cavity with a made-up pin or seal is refused; one with no pin is not', async () => {
    await seedHandBuilt(['1', '2', '3', '4'], { pin: { partNumber: 'MADE-UP-PIN' } })
    expect(errorsOf(await edit([gn('X1:2', 'X2:2')]))).toEqual(['op #1 (wire): X1:2: pin MADE-UP-PIN: not in library'])
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', color: 'RD' }]))[0]).toContain('X1:1: pin MADE-UP-PIN')
    await seedHandBuilt(['1', '2', '3', '4'], { pin: { partNumber: 'PIN-1' }, seal: { partNumber: 'MADE-UP-SEAL' } })
    expect(errorsOf(await edit([canCore('X1:2', 'X2:2')]))).toEqual(['op #1 (cable): X1:2: seal MADE-UP-SEAL: not in library'])
    await seedHandBuilt(['1', '2', '3', '4'], { pin: { partNumber: 'PIN-1' }, seal: { partNumber: 'SEAL-1' } })
    expect((await edit([gn('X1:2', 'X2:2')])).ok).toBe(true)
    await seedHandBuilt(['1', '2', '3', '4'])
    expect((await edit([gn('X1:2', 'X2:2')])).ok).toBe(true)
  })
})

describe('fix round 1 — rails on cable and set-wire', () => {
  it('cable part completeness', async () => {
    expect(errorsOf(await create([...twoConnectors, canCore('X1:1', 'X2:1', 'CAB-NODS')]))).toEqual([
      'op #3 (cable): CAB-NODS: no datasheet file'
    ])
  })
  it('set-wire part completeness', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1')])).ok).toBe(true)
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-XX' }]))).toEqual([
      'op #1 (set-wire): W-XX: not in library'
    ])
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', partNumber: 'HSG-4' }]))[0]).toContain(
      'HSG-4: is a connector, expected wire'
    )
  })
  it('the connector rail applies to cable ends and to set-wire ends', async () => {
    await seedHandBuilt(['1', '2', '3'])
    const mismatch = 'X1: cavities [1, 2, 3] do not match library record HSG-4 [1, 2, 3, 4]'
    expect(errorsOf(await edit([canCore('X1:2', 'X2:2')]))).toEqual([`op #1 (cable): ${mismatch}`])
    expect(errorsOf(await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', color: 'RD' }]))).toEqual([`op #1 (set-wire): ${mismatch}`])
  })
  it('set-wire with a new wire part takes that part\'s gauge (rail 2a)', async () => {
    expect((await create([...twoConnectors, gn('X1:1', 'X2:1')])).ok).toBe(true)
    expect((await edit([{ op: 'set-wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-075' }])).ok).toBe(true)
    expect((await docOnDisk()).wires[0]).toMatchObject({ gauge: { value: 0.75, unit: 'mm2' }, spec: { partNumber: 'W-075' }, color: { base: 'GN' } })
  })
})

describe('fix round 1 — minor', () => {
  it('M1: a refused batch leaves no half-applied document or history in the store', async () => {
    errorsOf(await create([...twoConnectors, gn('X1:1', 'X9:1')]))
    const st = useHarnessStore.getState()
    expect(st.doc.connectors).toEqual([])
    expect(st.past).toEqual([])
    expect(st.filePath).toBeNull()
  })
  it('M2: duplicate hand-built positions do not match the record', async () => {
    await seedHandBuilt(['1', '1', '2', '3', '4'])
    expect(errorsOf(await edit([gn('X1:3', 'X2:3')]))).toEqual([
      'op #1 (wire): X1: cavities [1, 1, 2, 3, 4] do not match library record HSG-4 [1, 2, 3, 4]'
    ])
  })
  it('M4: removing a cable also clears the twist, label and sleeving on it; the save is clean', async () => {
    expect(
      (
        await create([
          ...twoConnectors,
          { op: 'cable', partNumber: 'CAB-2', name: 'CAN-1', cores: [{ core: 'CAN_H', from: 'X1:1', to: 'X2:1' }, { core: 'CAN_L', from: 'X1:2', to: 'X2:2' }] }
        ])
      ).ok
    ).toBe(true)
    const doc = await docOnDisk()
    const cab = doc.cables[0]
    const seg = doc.wireRoutes[0].path
    doc.twists.push({ id: 'tw', wireIds: [...cab.coreWireIds], span: { segmentIds: seg } })
    doc.labels.push({ id: 'lb', target: { type: 'wire', wireId: cab.coreWireIds[0] }, kind: 'callout', text: 'CAN', pos: { x: 0, y: 0 } })
    doc.sleeving.push({ id: 'sl', target: { type: 'cable', cableId: cab.id }, span: { segmentIds: seg }, sleevingType: 'braided' })
    await saveHarness(file, doc)
    expect((await edit([{ op: 'remove', ref: 'CAN-1' }])).ok).toBe(true)
    const after = await loadHarness(file)
    expect(after.repairs).toEqual([])
    expect([after.doc.cables, after.doc.twists, after.doc.labels, after.doc.sleeving]).toEqual([[], [], [], []])
  })
})

describe('twist / untwist', () => {
  const pair = [
    { from: 'X1:3', to: 'X2:3' },
    { from: 'X1:4', to: 'X2:4' }
  ]
  const twistedPair = async () =>
    create([...twoConnectors, gn('X1:3', 'X2:3'), gn('X1:4', 'X2:4'), { op: 'twist', wires: pair, layLengthMm: 20 }])

  it('twists two plain wires over their shared routed run, with lay length; check shows TWISTED WITH', async () => {
    const r = await twistedPair()
    expect(r.ok).toBe(true)
    const doc = await docOnDisk()
    expect(doc.twists).toHaveLength(1)
    const tw = doc.twists[0]
    expect([...tw.wireIds].sort()).toEqual(doc.wires.map((w) => w.id).sort())
    const shared = doc.wireRoutes[0].path.filter((s) => doc.wireRoutes[1].path.includes(s))
    expect(shared.length).toBeGreaterThan(0)
    expect(tw.span.segmentIds).toEqual(shared)
    expect(tw.layLengthMm).toBe(20)
    expect(wiringTable(doc).rows.map((x) => x.twistedWith).filter(Boolean)).toHaveLength(2)
    expect((await loadHarness(file)).repairs).toEqual([])
  })

  it('start/end fractions land on the span', async () => {
    expect(
      (
        await create([
          ...twoConnectors,
          gn('X1:3', 'X2:3'),
          gn('X1:4', 'X2:4'),
          { op: 'twist', wires: pair, startFraction: 0.04, endFraction: 0.96 }
        ])
      ).ok
    ).toBe(true)
    expect((await docOnDisk()).twists[0].span).toMatchObject({ startFraction: 0.04, endFraction: 0.96 })
  })

  it('refuses a wire already twisted, a wire named twice, a missing wire and a cable core', async () => {
    expect((await twistedPair()).ok).toBe(true)
    expect(errorsOf(await edit([{ op: 'twist', wires: pair }]))).toEqual([
      'op #1 (twist): the wire X1:3 → X2:3 is already in a twist; untwist it first',
      'op #1 (twist): the wire X1:4 → X2:4 is already in a twist; untwist it first'
    ])
    expect(errorsOf(await edit([{ op: 'twist', wires: [pair[0], { from: 'X2:3', to: 'X1:3' }] }]))).toEqual([
      'op #1 (twist): the wire X2:3 → X1:3 is named twice'
    ])
    expect(errorsOf(await edit([{ op: 'twist', wires: [pair[0], { from: 'X1:1', to: 'X2:1' }] }]))).toEqual([
      'op #1 (twist): no wire between X1:1 and X2:1'
    ])
    expect(
      (
        await edit([
          { op: 'cable', partNumber: 'CAB-2', name: 'CAN-1', cores: [{ core: 'CAN_H', from: 'X1:1', to: 'X2:1' }, { core: 'CAN_L', from: 'X1:2', to: 'X2:2' }] }
        ])
      ).ok
    ).toBe(true)
    expect(errorsOf(await edit([{ op: 'twist', wires: [{ from: 'X1:1', to: 'X2:1' }, { from: 'X1:2', to: 'X2:2' }] }]))[0]).toContain(
      "is core CAN_H of cable CAN-1; a cable's cores are twisted by its record"
    )
  })

  it('refuses fractions out of order on a one-segment span', async () => {
    const ops: Op[] = [...twoConnectors, gn('X1:3', 'X2:3'), gn('X1:4', 'X2:4')]
    const r = await create([...ops, { op: 'twist', wires: pair, startFraction: 0.8, endFraction: 0.2 }])
    expect(errorsOf(r)).toEqual(['op #5 (twist): startFraction 0.8 must be before endFraction 0.2 on a one-segment span'])
  })

  it('untwist removes the twist holding the named wires; one that is not there is refused', async () => {
    expect((await twistedPair()).ok).toBe(true)
    expect((await edit([{ op: 'untwist', wires: [pair[1]] }])).ok).toBe(true)
    expect((await docOnDisk()).twists).toEqual([])
    expect(errorsOf(await edit([{ op: 'untwist', wires: pair }]))).toEqual(['op #1 (untwist): no twist holds X1:3 → X2:3, X1:4 → X2:4'])
  })

  it('unwiring a member drops a two-wire twist', async () => {
    expect((await twistedPair()).ok).toBe(true)
    expect((await edit([{ op: 'unwire', from: 'X1:3', to: 'X2:3' }])).ok).toBe(true)
    expect((await docOnDisk()).twists).toEqual([])
  })

  it('parseOps checks the twist shape', () => {
    expect(parseOps([{ op: 'twist', wires: [{ from: 'X1:1', to: 'X2:1' }] }])).toEqual({
      error: "op #1 (twist): 'wires' must be an array of at least 2 { from, to }"
    })
    expect(parseOps([{ op: 'twist', wires: pair, layLengthMm: 0 }])).toEqual({ error: "op #1 (twist): 'layLengthMm' must be a number > 0" })
    expect(parseOps([{ op: 'twist', wires: pair, endFraction: 1.5 }])).toEqual({
      error: "op #1 (twist): 'endFraction' must be a number from 0 to 1"
    })
    expect(parseOps([{ op: 'untwist', wires: [{ from: 'X1:1' }] }])).toEqual({ error: "op #1 (untwist): 'wires' [0] missing 'to'" })
  })
})

describe('PLC schematic operations', () => {
  const RAIL_OPS: Op[] = [
    { op: 'rail', name: 'L1', splices: ['XL1'] },
    { op: 'rail', name: 'L2', splices: ['XL2'] },
    { op: 'rail', name: 'L3', splices: ['XL3'] },
    { op: 'rail', name: '+24 V', side: 'top', splices: ['XP1', 'XP2'] },
    { op: 'rail', name: 'PE', side: 'bottom', splices: ['XPE'] },
    { op: 'rail', name: '0 V', side: 'bottom', splices: ['XM1'] }
  ]
  const setUp: Op[] = [{ op: 'drawing-type', type: 'circuit' }, ...RAIL_OPS, { op: 'circuit-generate' }]

  /** The fixture's library, but for the records of `without`. */
  beforeEach(async () => void (lib = await makeLibrary(tmp, circuitFixture().parts, [])))
  const libraryWithout = async (...without: string[]): Promise<void> => {
    for (const pn of without) rmSync(join(lib.dir, 'parts', `${pn}.json`))
    lib = await openLibrary(lib.dir)
  }
  const write = (doc: HarnessDocument): void => writeFileSync(file, serializeDocument(doc))
  /** The machine drawn as a formboard, with no rails and no layout. */
  const unlaid = (): HarnessDocument => {
    const { doc } = circuitFixture()
    delete doc.circuit
    delete doc.drawing.type
    return doc
  }
  /** The generated machine on disk, after `mutate`. */
  const laid = (mutate: (d: HarnessDocument) => void = () => {}): void => {
    const { doc } = generatedFixture()
    mutate(doc)
    write(doc)
  }
  const shown = async (): Promise<ShowCircuit> => showDocument(await docOnDisk(), lib.catalog).circuit!
  /** `K1.coil` → `3.0 r1`. */
  const cellsOf = (c: ShowCircuit): Record<string, string> =>
    Object.fromEntries(c.sheets.flatMap((s) => s.units.map((u) => [u.unit, `${s.number}.${u.column} r${u.row}`])))
  const summaryOf = (r: Awaited<ReturnType<typeof applyOps>>): string[] => {
    if (!r.ok) throw new Error(r.errors.join('; '))
    return r.summary
  }
  /** The refusal of one op on the file as it is, which must stay byte-identical. */
  const refusal = async (op: Op): Promise<string[]> => {
    const before = readFileSync(file)
    const errors = errorsOf(await edit([{ op: 'drawing-type', type: 'formboard' }, op]))
    expect(readFileSync(file).equals(before)).toBe(true)
    return errors.map((e) => e.replace(`op #2 (${op.op}): `, ''))
  }

  it('one batch turns a wired harness into a schematic, and says what each op did', async () => {
    write(unlaid())
    expect(summaryOf(await edit(setUp))).toEqual([
      'Drawing type is circuit.',
      'Rail L1 (top): XL1.',
      'Rail L2 (top): XL2.',
      'Rail L3 (top): XL3.',
      'Rail +24 V (top): XP1, XP2.',
      'Rail PE (bottom): XPE.',
      'Rail 0 V (bottom): XM1.',
      'Placed 16 units, 4 new sheets. Boxes: H1 (EX-LAMP).'
    ])
    const { doc } = generatedFixture()
    expect(await shown()).toEqual(showDocument(doc, lib.catalog).circuit)
    expect(Object.keys(cellsOf(await shown()))).toHaveLength(16)
    expect((await loadHarness(file)).repairs).toEqual([])
    // Nothing is left to do, and doing it again changes no byte.
    const text = readFileSync(file, 'utf8')
    expect(summaryOf(await edit(setUp)).at(-1)).toBe('Nothing to place.')
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  it('switching to a schematic and back leaves the file byte-identical', async () => {
    write(unlaid())
    const text = readFileSync(file, 'utf8')
    await edit([{ op: 'drawing-type', type: 'circuit' }])
    expect(readFileSync(file, 'utf8')).not.toBe(text)
    await edit([{ op: 'drawing-type', type: 'formboard' }])
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  it('Generate reports what it could not place', async () => {
    const doc = unlaid()
    doc.connectors.push({
      id: 'conn-X9',
      designator: 'X9',
      cavities: Array.from({ length: 61 }, (_, i) => ({ id: `x9-${i}`, position: String(i + 1), status: 'populated' as const }))
    })
    doc.wires.push({ ...doc.wires[0], id: 'x9', ends: [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'cavity', cavityId: 'x9-0' }] })
    write(doc)
    expect(summaryOf(await edit(setUp)).at(-1)).toContain('Not placed, too big for a sheet: X9.device.')
    expect((await shown()).unplaced).toEqual(['X9.device'])
  })

  it('places, moves and unplaces units by name, and edits sheets', async () => {
    write(unlaid())
    const summary = summaryOf(
      await edit([
        { op: 'drawing-type', type: 'circuit' },
        { op: 'circuit-place', unit: 'K1.coil', sheet: 1, column: 0, row: 0 },
        { op: 'circuit-place', unit: 'K1.aux', sheet: 1, column: 1, row: 0 },
        { op: 'circuit-place', unit: 'XP1', sheet: 2, column: 0, row: 0 },
        { op: 'circuit-place', unit: 'S1', sheet: 2, column: 1, row: 0 },
        { op: 'circuit-place', unit: 'CBL1', sheet: 2, column: 2, row: 0 },
        { op: 'circuit-place', unit: 'K1.coil', sheet: 2, column: 9, row: 4 },
        { op: 'circuit-sheet', sheet: 2, title: 'Coils', moveTo: 1 },
        { op: 'circuit-unplace', unit: 'K1' },
        { op: 'circuit-sheet', sheet: 2, remove: true }
      ])
    )
    expect(summary).toEqual([
      'Drawing type is circuit.',
      'Placed K1.coil on sheet 1 (new), column 0, row 0.',
      'Placed K1.aux on sheet 1, column 1, row 0.',
      'Placed XP1 on sheet 2 (new), column 0, row 0.',
      'Placed S1.b on sheet 2, column 1, row 0.',
      'Placed CBL1.shield:a on sheet 2, column 2, row 0.',
      'Placed K1.coil on sheet 2, column 9, row 4.',
      'Sheet 2 is now sheet 1: Coils.',
      'Unplaced K1.',
      'Removed sheet 2.'
    ])
    expect((await shown()).sheets).toEqual([
      {
        number: 1,
        title: 'Coils',
        units: [
          { unit: 'XP1', column: 0, row: 0 },
          { unit: 'S1.b', column: 1, row: 0 },
          { unit: 'CBL1.shield:a', column: 2, row: 0 }
        ]
      }
    ])
    expect(summaryOf(await edit([{ op: 'circuit-unplace', all: true }]))).toEqual(['Removed every placement and sheet.'])
    expect(summaryOf(await edit([{ op: 'circuit-unplace', all: true }]))).toEqual(['No unit is placed, and there are no sheets.'])
    expect((await shown()).sheets).toEqual([])
  })

  it('every refusal names the op, what is wrong and what there is, and leaves the file as it was', async () => {
    laid((d) => {
      d.connectors.push({ id: 'dup', designator: 'S1', cavities: [] })
      d.splices.push({ id: 'sp-dup', designator: 'B1', kind: 'clip' })
      d.cables.push({ id: 'cable-2', name: 'CBL2', coreWireIds: [d.wires[0].id] })
      d.circuit!.placements = d.circuit!.placements.filter((p) => p.ownerId !== 'conn-U1' || p.unit !== 'power')
    })
    const place = (unit: string, sheet = 1, column = 9, row = 0): Op => ({ op: 'circuit-place', unit, sheet, column, row })
    const cases: [Op, string][] = [
      [{ op: 'rail', name: 'N', splices: ['XP9', 'K1'] }, "no splice 'XP9' (splices: XL1, XL2, XL3, XP1, XP2, XPE, XM1, B1)"],
      [{ op: 'rail', name: 'N', splices: ['K1'] }, 'K1 is a connector; a rail is made of splices'],
      [{ op: 'rail', name: 'N', splices: ['B1'] }, "designator 'B1' names more than one body"],
      [{ op: 'rail', name: '+24 V', splices: ['XP1', 'XP1'] }, 'XP1 is listed twice.'],
      [{ op: 'rail', name: 'N', splices: ['XM1'] }, 'XM1 is already in rail 0 V. Take it out of that rail first.'],
      [{ op: 'rail', name: 'N', splices: [] }, 'There is no rail named N (rails: L1, L2, L3, +24 V, PE, 0 V).'],
      [place('K9.coil'), "no body or cable 'K9' (have: Q1, K1, U1, M1, A1, S1, B1, H1, S1, XL1, XL2, XL3, XP1, XP2, XPE, XM1, B1, CBL1, CBL2)"],
      [place('K1.nope'), "K1 has no unit 'nope' (units: K1.coil, K1.main, K1.aux)"],
      [place('K1'), 'K1 has 3 units; name one: K1.coil, K1.main, K1.aux'],
      [place('K1:coil'), "'K1:coil' is not a unit; write <designator>.<unit>, <designator> or <cable>.shield:<a|b>"],
      [place('S1.b'), "'S1' names 2 bodies/cables; cannot tell which one is meant"],
      [place('XP1'), 'XP1 is in rail +24 V, so it has no cell of its own.'],
      [place('CBL2'), 'CBL2 has no unit: no wire ends on its shield'],
      [place('K1.coil', 6), 'Sheet must be 1 to 5; 5 adds a sheet.'],
      [place('K1.coil', 0), 'Sheet must be 1 to 5; 5 adds a sheet.'],
      [place('K1.coil', 1, 10), 'K1.coil does not fit there: columns are 0 to 9 and rows 0 to 4.'],
      [place('K1.coil', 1, 0, -1), 'K1.coil does not fit there: columns are 0 to 9 and rows 0 to 4.'],
      [place('U1.power', 1, 9), 'U1.power does not fit there: it is 2 columns wide, and the row has 1 left. It can start in columns 0 to 8 and rows 0 to 4.'],
      [place('K1.coil', 1, 1, 0), 'Q1.main is already there.'],
      [{ op: 'circuit-unplace' }, 'give either unit or all: true'],
      [{ op: 'circuit-unplace', unit: 'K1', all: true }, 'give either unit or all: true, not both'],
      [{ op: 'circuit-unplace', unit: 'K9' }, "no body or cable 'K9' (have: Q1, K1, U1, M1, A1, S1, B1, H1, S1, XL1, XL2, XL3, XP1, XP2, XPE, XM1, B1, CBL1, CBL2)"],
      [{ op: 'circuit-unplace', unit: 'K1.nope' }, "K1 has no unit 'nope' (units: K1.coil, K1.main, K1.aux)"],
      [{ op: 'circuit-unplace', unit: 'XP1' }, 'XP1 is in rail +24 V, so it has no cell of its own.'],
      [{ op: 'circuit-unplace', unit: 'CBL1.shield:b' }, "CBL1 has no unit 'shield:b' (units: CBL1.shield:a)"],
      [{ op: 'circuit-sheet', sheet: 5, title: 'x' }, 'There is no sheet 5 (sheets: 1 to 4).'],
      [{ op: 'circuit-sheet', sheet: 1, moveTo: 5 }, 'A sheet can only move to 1 to 4.'],
      [{ op: 'circuit-sheet', sheet: 1, remove: true }, 'Sheet 1 is not empty. Unplace its units first.'],
      [{ op: 'circuit-sheet', sheet: 1, remove: true, title: 'x' }, 'A removed sheet takes no title or new place.'],
      [{ op: 'circuit-sheet', sheet: 1 }, 'nothing to do (give title, moveTo or remove)']
    ]
    for (const [op, message] of cases) expect((await refusal(op))[0], JSON.stringify(op)).toBe(message)
    // Every bad splice is named, not only the first.
    expect(await refusal(cases[0][0])).toHaveLength(2)
  })

  it('says which cells a wide unit takes', async () => {
    const wide = newLibraryPart('connector', 'EX-WIDE')
    wide.connector = {
      cavities: ['1', '2', '3', '4'].map((position) => ({ position })),
      circuit: { units: [{ key: 'w', symbol: 'box', top: ['1', '2', '3', '4'] }] }
    }
    lib = await makeLibrary(tmp, [wide], [])
    laid((d) => {
      d.connectors.push({ id: 'conn-W1', designator: 'W1', housing: { partNumber: 'EX-WIDE' }, cavities: [] })
    })
    expect(summaryOf(await edit([{ op: 'circuit-place', unit: 'W1', sheet: 1, column: 6, row: 1 }]))).toEqual([
      'Placed W1.w on sheet 1, column 6, row 1.'
    ])
    expect(await refusal({ op: 'circuit-place', unit: 'K1.coil', sheet: 1, column: 7, row: 1 })).toEqual([
      'W1.w is already there: it takes columns 6 to 7 and row 1.'
    ])
  })

  it('every name that show prints can be unplaced and placed again', async () => {
    laid((d) => {
      d.connectors[0].designator = 'Q1.2'
      d.freeTerminals.push({ id: 'ft', designator: 'T1', kind: 'ring' })
      d.wires.push({ ...d.wires[0], id: 't1', ends: [{ type: 'freeTerminal', terminalId: 'ft' }, { type: 'cavity', cavityId: 'cav-A1-I3' }] })
      d.circuit!.rails = d.circuit!.rails.filter((r) => r.name !== 'PE')
    })
    const before = await shown()
    expect(before.unplaced).toEqual(['A1.i3', 'T1', 'XPE'])
    for (const unit of before.unplaced) {
      const r = await edit([{ op: 'circuit-place', unit, sheet: 5, column: 0, row: 0 }])
      expect(summaryOf(r), unit).toEqual([`Placed ${unit} on sheet 5 (new), column 0, row 0.`])
      expect((await shown()).unplaced).not.toContain(unit)
      summaryOf(await edit([{ op: 'circuit-unplace', unit }, { op: 'circuit-sheet', sheet: 5, remove: true }]))
    }
    expect(await shown()).toEqual(before)
    const cells = before.sheets.flatMap((s) => s.units.map((u) => ({ ...u, sheet: s.number })))
    expect(cells.map((c) => c.unit)).toEqual(expect.arrayContaining(['Q1.2.main', 'CBL1.shield:a', 'H1.device']))
    for (const { unit, sheet, column, row } of cells) {
      expect(summaryOf(await edit([{ op: 'circuit-unplace', unit }])), unit).toEqual([`Unplaced ${unit}.`])
      expect(cellsOf(await shown())).not.toHaveProperty([unit])
      expect((await shown()).unplaced, unit).toContain(unit)
      summaryOf(await edit([{ op: 'circuit-place', unit, sheet, column, row }]))
      expect(await shown(), unit).toEqual(before)
    }
  })

  describe('when a record is gone', () => {
    beforeEach(async () => {
      laid()
      await libraryWithout('EX-CONTACTOR')
    })

    it('unplaces the units Generate names, one by one or as a device, and then generates', async () => {
      const before = await shown()
      const [error] = await refusal({ op: 'circuit-generate' })
      expect(error).toMatch(/^Generate stopped: .*unplace K1 first\.$/)
      const named = [...error.matchAll(/K1\.\w+/g)].map(([name]) => name)
      expect(named).toEqual(['K1.aux', 'K1.coil', 'K1.main'])
      expect(Object.keys(cellsOf(before))).toEqual(expect.arrayContaining(named))
      const oneByOne: Op[] = named.map((unit) => ({ op: 'circuit-unplace', unit }))
      expect(summaryOf(await edit([...oneByOne, { op: 'circuit-generate' }]))).toEqual([
        'Unplaced K1.aux.',
        'Unplaced K1.coil.',
        'Unplaced K1.main.',
        'Placed 1 unit, 0 new sheets. Boxes: K1 (EX-CONTACTOR).'
      ])
      laid()
      expect(summaryOf(await edit([{ op: 'circuit-unplace', unit: 'K1' }]))).toEqual(['Unplaced K1.'])
      expect(Object.keys(cellsOf(await shown())).filter((name) => name.startsWith('K1'))).toEqual([])
    })

    it('says so when a unit is not known for that reason', async () => {
      const place: Op = { op: 'circuit-place', unit: 'K1.coil', sheet: 1, column: 9, row: 0 }
      expect(await refusal(place)).toEqual(["K1 has no unit 'coil' (units: K1.device); EX-CONTACTOR: not in library"])
      expect(await refusal({ op: 'circuit-unplace', unit: 'K1.nope' })).toEqual([
        "K1 has no unit 'nope' (units: K1.device, K1.main, K1.coil, K1.aux); EX-CONTACTOR: not in library"
      ])
      writeFileSync(join(lib.dir, 'parts', 'EX-CONTACTOR.json'), '{')
      lib = await openLibrary(lib.dir)
      expect((await refusal(place))[0]).toMatch(/; EX-CONTACTOR: present but unreadable: /)
    })

    it('unplaces the box that stands for the device where the drawing names it', async () => {
      // K1's box stands in the cell of its first stored unit: sheet 1, column 1, row 1.
      expect(await refusal({ op: 'circuit-place', unit: 'A1.i3', sheet: 1, column: 1, row: 1 })).toEqual([
        'K1.device is already there: it takes columns 1 to 2 and row 1.'
      ])
      expect(summaryOf(await edit([{ op: 'circuit-unplace', unit: 'K1.device' }]))).toEqual(['Unplaced K1.'])
      expect((await shown()).unplaced).toEqual(['K1.device'])
    })
  })

  it('does not generate from a library folder without records, but still does the other ops', async () => {
    write(unlaid())
    lib = await makeLibrary(join(tmp, 'empty'), [], [])
    expect(await refusal({ op: 'circuit-generate' })).toEqual([
      'The parts library folder is empty or not loaded yet, so symbols are unknown.'
    ])
    expect((await docOnDisk()).circuit).toBeUndefined()
    expect(summaryOf(await edit([...setUp.slice(0, -1), { op: 'circuit-place', unit: 'K1', sheet: 1, column: 0, row: 0 }]))).toContain(
      'Placed K1.device on sheet 1 (new), column 0, row 0.'
    )
  })

  it('accepts every unit name in the findings', async () => {
    laid((d) => {
      d.circuit!.placements = d.circuit!.placements.filter((p) => p.unit !== 'coil' && p.unit !== 'shield:a')
      d.circuit!.placements.push({ ownerId: 'conn-S1', unit: 'old', sheetId: d.circuit!.sheets[0].id, column: 9, row: 4 })
    })
    const doc = await docOnDisk()
    const findings = circuitFindings(doc, layoutCircuit(doc, lib.catalog))
    const unplaced = findings.filter((f) => f.ruleId === 'circuit-unit-not-placed').map((f) => f.message.split(' has ')[0])
    expect(unplaced).toEqual(['CBL1 shield a', 'K1.coil'])
    expect((await shown()).unplaced).toEqual(['CBL1.shield:a', 'K1.coil'])
    for (const [column, unit] of unplaced.entries())
      summaryOf(await edit([{ op: 'circuit-place', unit, sheet: 5, column, row: 0 }]))
    // The unit its part does not have is listed too: it keeps the sheet from being empty.
    expect(cellsOf(await shown())).toHaveProperty(['S1.old'], '1.9 r4')
    expect(await refusal({ op: 'circuit-place', unit: 'S1.old', sheet: 5, column: 5, row: 0 })).toEqual([
      "S1 has no unit 'old' (units: S1.b); the place it still has in the layout can only be unplaced"
    ])
    expect(findings.map((f) => f.message)).toContain('S1: EX-BUTTON has no unit old, so nothing is drawn in its place')
    expect(summaryOf(await edit([{ op: 'circuit-unplace', unit: 'S1.old' }]))).toEqual(['Unplaced S1.old.'])
  })

  it('refuses a name that is a device and a unit at once', async () => {
    laid((d) => void (d.connectors.find((c) => c.designator === 'H1')!.designator = 'K1.coil'))
    expect(await refusal({ op: 'circuit-unplace', unit: 'K1.coil' })).toEqual([
      "'K1.coil' is a body and also a unit of K1; name the device's own units (K1.coil.device), or change its designator"
    ])
    expect(summaryOf(await edit([{ op: 'circuit-unplace', unit: 'K1.coil.device' }]))).toEqual(['Unplaced K1.coil.device.'])
    laid((d) => void d.splices.push({ id: 'sp', designator: 'K1.coil', kind: 'clip' }))
    expect(await refusal({ op: 'circuit-place', unit: 'K1.coil', sheet: 1, column: 9, row: 0 })).toEqual([
      "'K1.coil' is a body and also a unit of K1; change its designator"
    ])
    // A1.i3 has no wire, so no place either: only the library knows it.
    laid((d) => void d.splices.push({ id: 'sp', designator: 'A1.i3', kind: 'clip' }))
    expect(await refusal({ op: 'circuit-place', unit: 'A1.i3', sheet: 1, column: 9, row: 0 })).toEqual([
      "'A1.i3' is a body and also a unit of A1; change its designator"
    ])
  })

  it('refuses such a name also when only the layout still has the unit', async () => {
    const error = (own = ''): string[] => [`'A1.i1' is a body and also a unit of A1; ${own}change its designator`]
    const device = (d: HarnessDocument): void =>
      void (d.connectors.find((c) => c.designator === 'S1')!.designator = 'A1.i1')
    const splice = (d: HarnessDocument): void => void d.splices.push({ id: 'sp', designator: 'A1.i1', kind: 'clip' })
    const plc = join(lib.dir, 'parts', 'EX-PLC.json')
    const noBlock = JSON.parse(readFileSync(plc, 'utf8'))
    delete noBlock.connector.circuit
    const lost: [string, () => void][] = [
      ['a record without its circuit block', () => writeFileSync(plc, JSON.stringify(noBlock))],
      ['no record', () => rmSync(plc)]
    ]
    for (const [name, lose] of lost) {
      lose()
      lib = await openLibrary(lib.dir)
      laid(device)
      const before = await shown()
      expect(Object.keys(cellsOf(before)), name).toEqual(expect.arrayContaining(['A1.i1', 'A1.i1.b']))
      const own = "name the device's own units (A1.i1.b), or "
      expect(await refusal({ op: 'circuit-unplace', unit: 'A1.i1' }), name).toEqual(error(own))
      expect(await refusal({ op: 'circuit-place', unit: 'A1.i1', sheet: 1, column: 9, row: 0 }), name).toEqual(error(own))
      expect(summaryOf(await edit([{ op: 'circuit-unplace', unit: 'A1.i1.b' }])), name).toEqual(['Unplaced A1.i1.b.'])
      expect(cellsOf(await shown()), name).toHaveProperty(['A1.i1'])
      // With A1 off the layout nothing else has the name.
      const free = [{ op: 'circuit-unplace', unit: 'A1' }, { op: 'circuit-place', unit: 'A1.i1', sheet: 5, column: 0, row: 0 }]
      expect(summaryOf(await edit(free as Op[])), name).toEqual([
        'Unplaced A1.',
        'Placed A1.i1.b on sheet 5 (new), column 0, row 0.'
      ])

      laid(splice)
      expect(await refusal({ op: 'circuit-unplace', unit: 'A1.i1' }), name).toEqual(error())
    }
  })

  it('what an op removes also leaves the rails and the sheets', async () => {
    laid((d) => {
      d.splices.push({ id: 'splice-XJ', designator: 'XJ', kind: 'clip' })
      d.circuit!.placements.push({ ownerId: 'splice-XJ', unit: 'self', sheetId: d.circuit!.sheets[0].id, column: 9, row: 0 })
    })
    const r = await edit([
      { op: 'remove', ref: 'XP2' },
      { op: 'remove', ref: 'XPE' },
      { op: 'remove', ref: 'XJ' },
      { op: 'remove', ref: 'K1' },
      { op: 'remove', ref: 'CBL1' }
    ])
    expect(r.ok).toBe(true)
    const { doc, migrated, repairs } = await loadHarness(file)
    expect({ migrated, repairs }).toEqual({ migrated: [], repairs: [] })
    const { rails } = await shown()
    expect(rails.map((x) => `${x.name}: ${x.splices.join()}`)).toEqual(['L1: XL1', 'L2: XL2', 'L3: XL3', '+24 V: XP1', '0 V: XM1'])
    expect(doc.circuit!.placements.map((p) => p.ownerId).filter((id) => ['splice-XJ', 'conn-K1', 'cable-CBL1'].includes(id))).toEqual([])
    expect(doc.circuit!.sheets).toHaveLength(4)
  })

  it('a splice taken into a rail leaves its sheet', async () => {
    laid((d) => {
      d.circuit!.rails = d.circuit!.rails.filter((x) => x.name !== 'PE')
      d.circuit!.placements.push({ ownerId: 'splice-XPE', unit: 'self', sheetId: d.circuit!.sheets[0].id, column: 9, row: 0 })
    })
    expect(cellsOf(await shown())).toHaveProperty('XPE')
    expect((await edit([{ op: 'rail', name: 'PE', splices: ['XPE'] }])).ok).toBe(true)
    expect(cellsOf(await shown())).not.toHaveProperty('XPE')
  })

  it('notes a layout made while the drawing type is formboard', async () => {
    write(unlaid())
    const note =
      "note: the drawing type is formboard, so the schematic is not shown or printed; the operation drawing-type with type 'circuit' changes that"
    expect(summaryOf(await edit([RAIL_OPS[0]]))).toEqual(['Rail L1 (top): XL1.', note])
    // Not when the batch sets the type itself, and not for the other ops.
    expect(summaryOf(await edit([RAIL_OPS[1], { op: 'drawing-type', type: 'formboard' }]))).toHaveLength(2)
    expect(summaryOf(await edit([{ op: 'remove', ref: 'H1' }]))).toHaveLength(1)
  })

  it('parseOps checks the shapes', () => {
    const error = (op: object): unknown => (parseOps([op]) as { error: string }).error
    expect(parseOps(setUp)).toEqual(setUp)
    expect(error({ op: 'drawing-type', type: 'plan' })).toBe("op #1 (drawing-type): 'type' must be one of 'formboard', 'circuit'")
    expect(error({ op: 'rail', name: 'N' })).toBe("op #1 (rail): missing 'splices'")
    expect(error({ op: 'rail', name: ' ', splices: [] })).toBe("op #1 (rail): 'name' must be a non-empty string")
    expect(error({ op: 'rail', name: 'N', side: 'left', splices: [] })).toContain("'side' must be one of 'top', 'bottom'")
    expect(error({ op: 'rail', name: 'N', splices: 'XP1' })).toContain("'splices' must be an array of splice designators")
    expect(error({ op: 'rail', name: 'N', splices: ['XP1', 2] })).toContain("'splices' must be an array of splice designators")
    expect(error({ op: 'circuit-place', unit: 'K1', sheet: 1, column: 0.5, row: 0 })).toContain("'column' must be a whole number")
    expect(error({ op: 'circuit-unplace', all: false })).toBe("op #1 (circuit-unplace): 'all' must be true, or left out")
    expect(error({ op: 'circuit-sheet', sheet: 1, title: 3 })).toContain("'title' must be a string")
    expect(error({ op: 'circuit-generate', sheet: 1 })).toBe("op #1 (circuit-generate): unknown field 'sheet'")
  })
})
