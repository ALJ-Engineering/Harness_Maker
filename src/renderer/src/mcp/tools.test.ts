import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { emptyDocument } from '@shared/model/document'
import type { HarnessDocument } from '@shared/model/schema'
import { parseDocument } from '@shared/model/serialize'
import { newLibraryPart, type LibraryPart } from '@shared/parts/librarySchema'
import { LibraryCatalog } from '@shared/parts/catalog'
import { sanitisePartNumber } from '@shared/parts/images'
import type { EntityRef } from '@shared/drc'
import type { ToolOutcome } from '@shared/mcp'
import { useHarnessStore } from '../store'
import { full } from '../../../cli/testLibrary'
import { showDocument } from '../../../cli/show'
import { ensureLibraryDirs, writePart } from '../../../main/partsLibrary'
import { settings } from '../../../main/partsImagesIpc'
import { registerPartsLibraryHandlers } from '../../../main/partsLibraryIpc'
import { listLibrary } from './library'
import { runTool, type ListedLibrary, type ToolContext } from './tools'

/** Main's IPC handlers, for the tests that list a real library folder. */
const ipc = vi.hoisted(() => new Map<string, () => Promise<unknown>>())
vi.mock('electron', () => ({
  app: { getPath: () => 'no-user-data' },
  ipcMain: { handle: (channel: string, run: () => Promise<unknown>) => ipc.set(channel, run) }
}))

const s = () => useHarnessStore.getState()
const mm05 = { value: 0.5, unit: 'mm2' as const }

function connector(pn: string, positions: string[]): LibraryPart {
  const c = full(newLibraryPart('connector', pn))
  c.connector = { cavities: positions.map((position) => ({ position, defaultPin: 'PIN-1' })) }
  return c
}

/** An in-memory library: every part complete, every one with a datasheet. */
function memLibrary(parts: LibraryPart[]): ListedLibrary {
  return {
    dir: 'mem',
    catalog: new LibraryCatalog(parts),
    datasheets: new Set(parts.map((p) => sanitisePartNumber(p.partNumber))),
    errors: [],
    dirExists: true
  }
}

const wire = full(newLibraryPart('wire', 'W-05'))
wire.wire = { gauge: mm05 }
const LIB = memLibrary([connector('HSG-4', ['1', '2', '3', '4']), full(newLibraryPart('pin', 'PIN-1')), wire])

let selected: EntityRef[]
let saved: { path: string; text: string }[]
function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    library: async () => LIB,
    images: () => ({}),
    placeAt: () => ({ x: 100, y: 50 }),
    views: () => ['schematic'],
    select: (ref) => (selected.push(ref), true),
    save: async (path, text) => (saved.push({ path, text }), path),
    ...over
  }
}

function pinnedEmpty(): HarnessDocument {
  const doc = emptyDocument()
  doc.drawing.sheetOrigin = { x: 0, y: 0 }
  return doc
}

beforeEach(() => {
  s().setDocument(pinnedEmpty(), '/tmp/t.harness.json')
  selected = []
  saved = []
})

const call = (name: string, args?: unknown, c = ctx()) => runTool(name, args, c)
function ok(r: ToolOutcome): any {
  if (!r.ok) throw new Error(`expected ok, got: ${r.errors.join('; ')}`)
  return r.result
}
function errors(r: ToolOutcome): string[] {
  if (r.ok) throw new Error(`expected a refusal, got ${JSON.stringify(r.result)}`)
  return r.errors
}

const twoWired = [
  { op: 'place', kind: 'connector', partNumber: 'HSG-4' },
  { op: 'place', kind: 'connector', partNumber: 'HSG-4' },
  { op: 'wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-05', color: 'GN' }
]

describe('apply_ops', () => {
  it('runs the CLI grammar on the open document as ONE undo step', async () => {
    const before = s().doc
    const r = ok(await call('apply_ops', { ops: twoWired }))
    expect(r.summary).toEqual([
      'placed connector X1 (HSG-4)',
      'placed connector X2 (HSG-4)',
      'wired X1:1 → X2:1 GN 0.5 mm2 (W-05)'
    ])
    expect(s().doc.connectors.map((c) => c.designator)).toEqual(['X1', 'X2'])
    expect(s().past).toEqual([before])
    expect(s().dirty).toBe(true)
    expect(s().filePath).toBe('/tmp/t.harness.json')
    s().undo()
    expect(s().doc).toBe(before)
  })

  it('places new bodies at the context position', async () => {
    ok(await call('apply_ops', { ops: twoWired.slice(0, 1) }))
    const p = s().doc.placements.find((x) => x.refId === s().doc.connectors[0].id)!
    expect(p.pos.x).toBeCloseTo(100, -2)
    expect(p.pos.y).toBeCloseTo(50, -2)
  })

  it('a refusal leaves doc, history and dirty exactly as they were (unlike the CLI, never an empty doc)', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    const snap = s()
    const e = errors(
      await call('apply_ops', {
        ops: [
          { op: 'place', kind: 'connector', partNumber: 'HSG-4' },
          { op: 'wire', from: 'X1:9', to: 'X2:1', partNumber: 'W-05', color: 'GN' }
        ]
      })
    )
    expect(e).toEqual(["op #2 (wire): X1 has no cavity '9' (positions: 1, 2, 3, 4)"])
    expect(s().doc).toBe(snap.doc)
    expect(s().past).toBe(snap.past)
    expect(s().future).toBe(snap.future)
    expect(s().dirty).toBe(snap.dirty)
  })

  it('passes the grammar shape errors through', async () => {
    expect(errors(await call('apply_ops', { ops: [{ op: 'place', kind: 'connector' }] }))).toEqual([
      "op #1 (place): missing 'partNumber'"
    ])
    expect(errors(await call('apply_ops', { ops: 'nope' }))).toEqual(["arguments: 'ops' must be an array"])
  })

  it('refuses without a parts library, and changes nothing', async () => {
    const before = s().doc
    expect(errors(await call('apply_ops', { ops: twoWired }, ctx({ library: async () => null })))[0]).toMatch(
      /no parts library folder/
    )
    expect(s().doc).toBe(before)
  })
})

describe('a PLC schematic', () => {
  const { parts } = circuitFixture()
  const withPlc = (over: Partial<ToolContext> = {}) => ctx({ library: async () => memLibrary(parts), ...over })
  const open = (doc: HarnessDocument): void => s().setDocument(doc, '/tmp/t.harness.json')
  const unlaid = (): HarnessDocument => {
    const { doc } = circuitFixture()
    delete doc.circuit
    delete doc.drawing.type
    return doc
  }

  it('type, rail and Generate in one batch are ONE undo step', async () => {
    open(unlaid())
    const before = s().doc
    const ops = [
      { op: 'drawing-type', type: 'circuit' },
      { op: 'rail', name: '+24 V', splices: ['XP1', 'XP2'] },
      { op: 'circuit-generate' }
    ]
    const r = ok(await call('apply_ops', { ops }, withPlc()))
    expect(r.summary.slice(0, 2)).toEqual(['Drawing type is circuit.', 'Rail +24 V (top): XP1, XP2.'])
    expect(r.summary[2]).toMatch(/^Placed \d+ units, \d new sheets\./)
    expect(s().past).toEqual([before])
    s().undo()
    expect(s().doc).toBe(before)
  })

  it('a refused batch leaves the document as it was', async () => {
    open(generatedFixture().doc)
    const snap = s()
    const ops = [{ op: 'circuit-unplace', unit: 'K1' }, { op: 'circuit-place', unit: 'K1.nope', sheet: 1, column: 0, row: 0 }]
    expect(errors(await call('apply_ops', { ops }, withPlc()))).toEqual([
      "op #2 (circuit-place): K1 has no unit 'nope' (units: K1.coil, K1.main, K1.aux)"
    ])
    expect(s().doc).toBe(snap.doc)
    expect(s().past).toBe(snap.past)
    expect(s().dirty).toBe(snap.dirty)
  })

  it('what an op removes also leaves the rails and the sheets', async () => {
    open(generatedFixture().doc)
    ok(await call('apply_ops', { ops: ['XP1', 'XPE', 'K1', 'CBL1'].map((ref) => ({ op: 'remove', ref })) }, withPlc()))
    const { rails, placements } = s().doc.circuit!
    expect(rails.map((r) => r.spliceIds.join())).toEqual(['splice-XL1', 'splice-XL2', 'splice-XL3', 'splice-XP2', 'splice-XM1'])
    expect(placements.filter((p) => ['conn-K1', 'cable-CBL1'].includes(p.ownerId))).toEqual([])
    expect(s().past).toHaveLength(1)
  })

  it('get_document lists its rails, sheets and units', async () => {
    const { doc, catalog } = generatedFixture()
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
    open(doc)
    const r = ok(await call('get_document', {}, withPlc()))
    expect(r.circuit).toEqual(showDocument(doc, catalog).circuit)
    expect(r.circuit.unplaced).toEqual(['K1.coil'])
    expect(r).not.toHaveProperty('notes')
    const none = ok(await call('get_document', {}, withPlc({ library: async () => null })))
    expect(none.circuit.sheets).toEqual(r.circuit.sheets)
    expect(none.notes).toEqual(['no parts library folder is set; every device counts as one box'])
  })

  it('check tells an agent the operation that lays it out', async () => {
    open(circuitFixture().doc)
    const { findings } = ok(await call('check', {}, withPlc()))
    const said = findings.filter((f: { ruleId: string }) => f.ruleId === 'circuit-wire-not-drawn')
    expect(said.map((f: { message: string }) => f.message)).toEqual(['Nothing is placed yet. Run the circuit-generate operation.'])
  })

  it('get_document of a formboard is as it was, and does not list the library', async () => {
    const { doc } = generatedFixture()
    delete doc.drawing.type
    open(doc)
    const library = vi.fn(async () => null)
    const r = ok(await call('get_document', {}, withPlc({ library })))
    expect(Object.keys(r)).toEqual(['filePath', 'dirty', 'sheet', 'titleBlock', 'bodies', 'wireCount', 'cables'])
    expect(library).not.toHaveBeenCalled()
  })
})

describe('the parts library folder that is set', () => {
  const { parts } = circuitFixture()
  let tmp: string
  let dir: string
  /** The library as the app lists it: `listLibrary` on main's own handlers. */
  const onDisk = ctxOf(() => dir)
  function ctxOf(set: () => string | undefined): () => ToolContext {
    return () => {
      vi.spyOn(settings, 'read').mockResolvedValue({ partsLibraryDir: set() })
      return ctx({ library: listLibrary })
    }
  }
  const batch = [
    { op: 'drawing-type', type: 'circuit' },
    { op: 'rail', name: '+24 V', splices: ['XP1', 'XP2'] },
    { op: 'circuit-generate' }
  ]
  const openUnlaid = (): void => {
    const { doc } = circuitFixture()
    delete doc.circuit
    delete doc.drawing.type
    s().setDocument(doc, '/tmp/t.harness.json')
  }
  /** `ops` is refused with `error`, and the document, its history and the dirty flag stay. */
  const refused = async (ops: object[], error: unknown, c = onDisk()): Promise<void> => {
    const { doc, past, future, dirty } = s()
    expect(errors(await call('apply_ops', { ops }, c))).toEqual([error])
    expect(s().doc).toBe(doc)
    expect([s().past, s().future]).toEqual([past, future])
    expect(s().dirty).toBe(dirty)
  }

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'mcp-library-'))
    dir = join(tmp, 'library')
    registerPartsLibraryHandlers()
    const invoke = (channel: string) => () => ipc.get(channel)!()
    vi.stubGlobal('window', { api: { libraryGetDir: invoke('library:getDir'), libraryList: invoke('library:list') } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('is not there: every batch is refused as by the CLI, and the reads say so', async () => {
    openUnlaid()
    await refused(batch, `parts library folder ${dir} does not exist`)
    await refused([{ op: 'remove', ref: 'H1' }], `parts library folder ${dir} does not exist`)

    s().setDocument(generatedFixture().doc, '/tmp/t.harness.json')
    const r = ok(await call('get_document', {}, onDisk()))
    expect(r.notes).toEqual([`parts library folder ${dir} does not exist; every device counts as one box`])
    expect(r.circuit).toEqual(showDocument(s().doc).circuit)
    const c = ok(await call('check', {}, onDisk()))
    expect(c.incompleteParts).toBeNull()
    expect(c.notes).toEqual([`parts library folder ${dir} does not exist; incomplete parts were not computed`])
  })

  it('is there and empty: a library without parts, as for the CLI', async () => {
    for (const make of [() => ensureLibraryDirs(dir), async () => void mkdirSync(dir)]) {
      rmSync(dir, { recursive: true, force: true })
      await make()
      openUnlaid()
      await refused(
        batch,
        'op #3 (circuit-generate): The parts library folder is empty or not loaded yet, so symbols are unknown.'
      )
      ok(await call('apply_ops', { ops: batch.slice(0, -1) }, onDisk()))
      expect(ok(await call('get_document', {}, onDisk()))).not.toHaveProperty('notes')
      const c = ok(await call('check', {}, onDisk()))
      expect(c.incompleteParts).toContainEqual({ partNumber: 'EX-PLC', reasons: ['EX-PLC: not in library'] })
      expect(c.notes).toEqual([])
    }
  })

  it('cannot be listed: refused with the reason', async () => {
    mkdirSync(dir)
    writeFileSync(join(dir, 'parts'), 'a file')
    openUnlaid()
    const why = new RegExp(`^cannot open parts library ${dir}: ENOTDIR`)
    await refused(batch, expect.stringMatching(why))
    expect(ok(await call('check', {}, onDisk())).notes).toEqual([expect.stringMatching(why)])
  })

  it('has one record that cannot be read: only that part is missing', async () => {
    await ensureLibraryDirs(dir)
    for (const p of parts) await writePart(dir, p)
    writeFileSync(join(dir, 'parts', 'EX-LAMP.json'), '{')
    openUnlaid()
    const { summary } = ok(await call('apply_ops', { ops: batch }, onDisk()))
    expect(summary.at(-1)).toMatch(/Boxes: H1 \(EX-LAMP\)\.$/)
    expect(ok(await call('get_document', {}, onDisk()))).not.toHaveProperty('notes')
    const c = ok(await call('check', {}, onDisk()))
    expect(c.notes).toEqual([])
    expect(c.incompleteParts).toContainEqual({
      partNumber: 'EX-LAMP',
      reasons: ['EX-LAMP: present but unreadable: not valid JSON']
    })
  })

  it('none is set', async () => {
    const none = ctxOf(() => undefined)
    openUnlaid()
    await refused(batch, expect.stringMatching(/^no parts library folder is set — /), none())
    expect(ok(await call('check', {}, none())).notes).toEqual([
      'no parts library folder is set; incomplete parts were not computed'
    ])
  })
})

describe('arguments', () => {
  it('refuses an unknown tool and unknown fields', async () => {
    expect(errors(await call('open_document'))).toEqual(["unknown tool 'open_document'"])
    expect(errors(await call('get_document', { verbose: true }))).toEqual(["arguments: unknown field 'verbose'"])
    expect(errors(await call('get_document', 'x'))).toEqual(['arguments: must be an object'])
  })
})

describe('reads', () => {
  it('get_document: file, dirty, sheet and the CLI show summary', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    const r = ok(await call('get_document'))
    expect(r).toMatchObject({
      filePath: '/tmp/t.harness.json',
      dirty: true,
      sheet: { paper: 'A3', orientation: 'landscape' },
      wireCount: 1,
      cables: [],
      bodies: [
        { designator: 'X1', kind: 'connector', partNumber: 'HSG-4' },
        { designator: 'X2', kind: 'connector', partNumber: 'HSG-4' }
      ]
    })
  })

  it('get_layout: bodies by designator, segments by id with lengths in mm', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    ok(await call('edit_layout', { ops: [{ op: 'move', node: 'X1', x: 0, y: 0 }, { op: 'move', node: 'X2', x: 300, y: 400 }] }))
    const r = ok(await call('get_layout'))
    expect(r.bodies).toEqual([
      { designator: 'X1', kind: 'connector', x: 0, y: 0 },
      { designator: 'X2', kind: 'connector', x: 300, y: 400 }
    ])
    expect(r.segments).toHaveLength(1)
    expect(r.segments[0]).toMatchObject({ wires: 1, drawnLengthMm: 500, lengthMm: 500, specifiedLengthMm: null, broken: false })
    expect([r.segments[0].from, r.segments[0].to].sort()).toEqual(['X1', 'X2'])
  })

  it('check: the CLI check result plus load notes', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    const r = ok(await call('check'))
    expect(r.wiring).toHaveLength(1)
    expect(r.incompleteParts).toEqual([])
    expect(r.notes).toEqual([])
    const noLib = ok(await call('check', {}, ctx({ library: async () => null })))
    expect(noLib.incompleteParts).toBeNull()
    expect(noLib.notes[0]).toMatch(/no parts library folder/)
  })
})

describe('check, on how the drawing prints', () => {
  it('reports what overlaps, the pictures the canvas shows included', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    ok(await call('edit_layout', { ops: [{ op: 'move', node: 'X1', x: 50, y: 50 }, { op: 'move', node: 'X2', x: 350, y: 50 }] }))
    const x1 = s().doc.connectors[0].id
    s().setBlockPos({ kind: 'picture', id: x1, pos: { x: 180, y: 35 } })
    const messages = async (c: ToolContext): Promise<string[]> =>
      ok(await call('check', {}, c)).findings.map((f: { message: string }) => f.message)
    expect(await messages(ctx())).not.toContain('Picture of X1 overlaps segment X1–X2')
    const images = () => ({ 'HSG-4': { href: 'x', pxW: 100, pxH: 100 } })
    expect(await messages(ctx({ images }))).toContain('Picture of X1 overlaps segment X1–X2')
  })
})

describe('edit_layout', () => {
  beforeEach(async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    ok(await call('edit_layout', { ops: [{ op: 'move', node: 'X1', x: 0, y: 0 }, { op: 'move', node: 'X2', x: 400, y: 0 }] }))
  })
  const layout = async () => ok(await call('get_layout'))

  it('segment-length with fit redraws the limb, as one undo step', async () => {
    const seg = (await layout()).segments[0].id
    const before = s().past.length
    const r = ok(await call('edit_layout', { ops: [{ op: 'segment-length', segment: seg, mm: 450, fit: 'to' }] }))
    expect(r.summary[0]).toMatch(/is 450 mm; redrawn/)
    expect((await layout()).segments[0]).toMatchObject({ specifiedLengthMm: 450, drawnLengthMm: 450, broken: false })
    expect(s().past.length).toBe(before + 1)
  })

  it('branch splits a limb at its midpoint; merge needs branch points', async () => {
    const seg = (await layout()).segments[0].id
    const r = ok(await call('edit_layout', { ops: [{ op: 'branch', segment: seg }] }))
    const l = await layout()
    expect(l.branchPoints).toHaveLength(1)
    expect(l.branchPoints[0]).toMatchObject({ x: 200, y: 0 })
    expect(r.summary[0]).toContain(l.branchPoints[0].id)
    expect(l.segments).toHaveLength(2)
    expect(errors(await call('edit_layout', { ops: [{ op: 'merge', from: l.branchPoints[0].id, into: 'nope' }] }))).toEqual([
      "op #1 (merge): no branch point 'nope' (get_layout lists them)"
    ])
  })

  it('a refused op undoes the ops before it', async () => {
    const snap = s()
    const e = errors(
      await call('edit_layout', { ops: [{ op: 'move', node: 'X1', x: 10, y: 10 }, { op: 'move', node: 'X9', x: 0, y: 0 }] })
    )
    expect(e[0]).toMatch(/^op #2 \(move\): no body or branch point 'X9'/)
    expect(s().doc).toBe(snap.doc)
    expect(s().past).toBe(snap.past)
  })

  it('shape-checks like the op grammar', async () => {
    expect(errors(await call('edit_layout', { ops: [{ op: 'move', node: 'X1', x: '1', y: 0 }] }))).toEqual([
      "op #1 (move): 'x' must be a finite number"
    ])
    expect(errors(await call('edit_layout', { ops: [{ op: 'spin' }] }))[0]).toMatch(/'op' must be one of move, branch, merge, segment-length/)
    expect(errors(await call('edit_layout', { ops: [{ op: 'segment-length', segment: 's', mm: 0 }] }))[0]).toMatch(/above 0/)
  })
})

describe('set_drawing', () => {
  it('sets the sheet and patches the title block in one undo step', async () => {
    const before = s().past.length
    const r = ok(
      await call('set_drawing', {
        sheet: { paper: 'A2', orientation: 'landscape' },
        titleBlock: { title: 'Main loom', revision: 'B', drawnBy: { name: 'Agent', date: '2026-10-27' } }
      })
    )
    expect(r.summary).toEqual(['sheet A2 landscape', 'title block: title, revision, drawnBy'])
    expect(s().doc.drawing.sheet).toEqual({ paper: 'A2', orientation: 'landscape' })
    expect(s().doc.drawing.titleBlock).toMatchObject({ title: 'Main loom', revision: 'B', drawnBy: { name: 'Agent' } })
    expect(s().past.length).toBe(before + 1)
  })

  it('validates a plotter roll and refuses a length on cut paper', async () => {
    expect(errors(await call('set_drawing', { sheet: { paper: 'Plotter', orientation: 'landscape', lengthMm: 10 } }))[0]).toMatch(
      /lengthMm must be/
    )
    expect(errors(await call('set_drawing', { sheet: { paper: 'A3', orientation: 'landscape', lengthMm: 2000 } }))).toEqual([
      "sheet: lengthMm is only for a plotter roll ('Plotter', 'Plotter297')"
    ])
    // The 297 mm roll may be cut as short as its width; the 914 mm one may not.
    expect(errors(await call('set_drawing', { sheet: { paper: 'Plotter297', orientation: 'landscape', lengthMm: 296 } }))).toEqual([
      'sheet: lengthMm must be 297–5000 mm for a Plotter297 roll'
    ])
    expect(errors(await call('set_drawing', { sheet: { paper: 'Plotter', orientation: 'landscape', lengthMm: 600 } }))[0]).toMatch(
      /must be 914–5000 mm/
    )
    await call('set_drawing', { sheet: { paper: 'Plotter297', orientation: 'landscape', lengthMm: 600 } })
    expect(s().doc.drawing.sheet).toEqual({ paper: 'Plotter297', orientation: 'landscape', lengthMm: 600 })
    expect(errors(await call('set_drawing', {}))).toEqual(['nothing to set (give sheet and/or titleBlock)'])
  })
})

describe('select', () => {
  it('resolves a designator and hands the ref to the shell', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    expect(ok(await call('select', { ref: 'X2' }))).toEqual({ selected: 'X2', kind: 'connector' })
    expect(selected).toEqual([{ kind: 'connector', id: s().doc.connectors[1].id }])
  })

  it('refuses an unknown name, and one no visible pane can draw', async () => {
    expect(errors(await call('select', { ref: 'X1' }))[0]).toMatch(/nothing named 'X1'/)
    ok(await call('apply_ops', { ops: twoWired }))
    expect(errors(await call('select', { ref: 'X1' }, ctx({ select: () => false })))).toEqual([
      'X1 is not drawn in the visible view(s) — a segment or branch point shows on the formboard, a wire in the schematic'
    ])
  })

  it('says that a PLC schematic view has nothing to select, and which views have', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    const wireId = s().doc.wires[0].id
    for (const views of [['circuit'], ['circuit', 'formboard']] as const)
      expect(errors(await call('select', { ref: wireId }, ctx({ views: () => views, select: () => false })))).toEqual([
        `${wireId} cannot be selected: the PLC schematic view has nothing to select. The Schematic view has the bodies and wires, the Formboard view the bodies, segments and branch points.`
      ])
    // A pane beside it that draws the element is enough.
    ok(await call('select', { ref: 'X1' }, ctx({ views: () => ['circuit', 'schematic'] })))
  })
})

describe('save_document', () => {
  it('writes the document to its own path and marks it saved', async () => {
    ok(await call('apply_ops', { ops: twoWired }))
    expect(ok(await call('save_document'))).toEqual({ path: '/tmp/t.harness.json' })
    expect(saved).toHaveLength(1)
    expect(parseDocument(saved[0].text).connectors).toHaveLength(2)
    expect(s().dirty).toBe(false)
  })

  it('refuses a document that was never saved', async () => {
    s().setDocument(pinnedEmpty(), null)
    const save = vi.fn()
    expect(errors(await call('save_document', {}, ctx({ save })))[0]).toMatch(/never been saved/)
    expect(save).not.toHaveBeenCalled()
  })
})
