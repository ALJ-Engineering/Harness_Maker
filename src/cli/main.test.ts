import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { planGenerate } from '@shared/circuit/generate'
import { resolveUnits } from '@shared/circuit/units'
import type { HarnessDocument } from '@shared/model/schema'
import { serializeDocument } from '@shared/model/serialize'
import { newLibraryPart } from '@shared/parts/librarySchema'
import { main, USAGE } from './main'
import type { CliIO } from './io'
import { parseOps } from './ops'
import { full, makeLibrary } from './testLibrary'
import { loadHarness } from './session'

let tmp: string
let out: string[]
let err: string[]
let stdin = ''
const mm05 = { value: 0.5, unit: 'mm2' as const }

const io = (env: Record<string, string | undefined> = {}): CliIO => ({
  out: (s) => out.push(s),
  err: (s) => err.push(s),
  env,
  home: tmp,
  platform: 'darwin',
  readStdin: async () => stdin,
  stdinLines: async function* () {}
})
const run = (...argv: string[]) => main(argv, io())
const json = () => JSON.parse(out[out.length - 1])
const rec = (name: string, o: object) => {
  const f = join(tmp, name + '.json')
  writeFileSync(f, JSON.stringify(o))
  return f
}

/** Enough of a PNG for the library to size it. */
function pngHeader(w: number, h: number): Buffer {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12)
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'harness-main-'))
  out = []
  err = []
  stdin = ''
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

async function buildLibrary(): Promise<string> {
  const lib = join(tmp, 'lib')
  mkdirSync(lib)
  const pdf = join(tmp, 'ds.pdf')
  writeFileSync(pdf, '%PDF-1.4\n%%EOF\n')
  const hsg = full(newLibraryPart('connector', 'HSG-2'))
  hsg.connector = { cavities: [{ position: '1', defaultPin: 'PIN-1' }, { position: '2', defaultPin: 'PIN-1' }] }
  const pin = full(newLibraryPart('pin', 'PIN-1'))
  const wire = full(newLibraryPart('wire', 'W-05'))
  wire.wire = { gauge: mm05 }
  for (const [n, p] of [['pin', pin], ['hsg', hsg], ['wire', wire]] as const) {
    expect(await run('library', 'put', rec(n, p), '--datasheet', pdf, '--library', lib)).toBe(0)
  }
  out = []
  return lib
}

describe('harness commands', () => {
  it('new -> library put -> apply -> check --json: two wiring rows, wired cavities not flagged', async () => {
    const lib = await buildLibrary()
    const file = join(tmp, 'h.harness.json')
    expect(await run('new', file)).toBe(0)
    expect(existsSync(file)).toBe(true)
    const ops = [
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-05', color: 'RD' },
      { op: 'wire', from: 'X1:2', to: 'X2:2', partNumber: 'W-05', color: 'BK' }
    ]
    stdin = JSON.stringify(ops)
    expect(await run('apply', file, '-', '--library', lib), err.join('')).toBe(0)
    out = []
    expect(await run('check', file, '--library', lib, '--json')).toBe(0)
    const r = json()
    expect(r.wiring).toHaveLength(2)
    expect(r.wiring[0]).toMatchObject({ from: expect.any(String), to: expect.any(String), size: '0.5 mm²', conductorPn: 'W-05' })
    expect(r.pinouts).toHaveLength(2)
    expect(r.incompleteParts).toEqual([])
    const unconn = r.findings.filter((f: { ruleId: string }) => f.ruleId === 'unconnected-populated-cavity')
    expect(unconn).toEqual([])
  })

  it('check names what prints on top of what, part pictures included', async () => {
    const lib = await buildLibrary()
    const png = join(tmp, 'photo.png')
    writeFileSync(png, pngHeader(100, 100))
    await run('library', 'put', join(tmp, 'hsg.json'), '--picture', png, '--library', lib)
    const file = join(tmp, 'o.harness.json')
    stdin = JSON.stringify([
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-05', color: 'RD' }
    ])
    expect(await run('apply', file, '-', '--create', '--library', lib), err.join('')).toBe(0)
    // As if the user had dragged X1's picture onto the middle of the wire.
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    const [a, b] = doc.connectors.map((c: { id: string }) => doc.placements.find((p: { refId: string }) => p.refId === c.id))
    a.pos = { x: 0, y: 0 }
    b.pos = { x: 300, y: 0 }
    doc.drawing.blocks = { picture: { [a.refId]: { x: 135, y: -15 } } }
    writeFileSync(file, JSON.stringify(doc))
    out = []
    expect(await run('check', file, '--library', lib)).toBe(0)
    expect(out.join('\n')).toContain('[overlap] Picture of X1 overlaps segment X1–X2')
    // No library, no picture on the drawing: nothing to report.
    out = []
    expect(await run('check', file)).toBe(0)
    expect(out.join('\n')).not.toContain('Picture of X1')
  })

  it('a file from new and from apply loads through the app\'s parse+reconcile path with no repair or migration notice', async () => {
    const lib = await buildLibrary()
    const a = join(tmp, 'a.harness.json')
    const b = join(tmp, 'b.harness.json')
    await run('new', a)
    stdin = JSON.stringify([
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-05', color: 'RD' }
    ])
    expect(await run('apply', b, '-', '--create', '--library', lib)).toBe(0)
    for (const f of [a, b]) {
      const r = await loadHarness(f)
      expect(r.repairs).toEqual([])
      expect(r.migrated).toEqual([])
    }
  })

  it('apply from a file path, --create, and a refusal exits 1 with the problem named', async () => {
    const lib = await buildLibrary()
    const file = join(tmp, 'c.harness.json')
    const opsFile = rec('ops', [{ op: 'place', kind: 'connector', partNumber: 'HSG-2' }])
    expect(await run('apply', file, opsFile, '--create', '--library', lib)).toBe(0)
    expect(out.join('')).toContain('placed connector X1 (HSG-2)')
    const before = readFileSync(file, 'utf8')
    err = []
    const bad = rec('bad', [{ op: 'place', kind: 'connector', partNumber: 'NOPE' }])
    expect(await run('apply', file, bad, '--library', lib)).toBe(1)
    expect(err.join('')).toContain('NOPE')
    expect(readFileSync(file, 'utf8')).toBe(before)
    err = []
    expect(await run('apply', file, rec('junk', { a: 1 }), '--library', lib)).toBe(1)
    expect(err.join('')).toContain('JSON array')
    out = []
    expect(await run('apply', file, opsFile, '--library', lib, '--json')).toBe(0)
    expect(json()).toMatchObject({ ok: true })
  })

  it('apply and library refuse clearly with no library folder', async () => {
    const file = join(tmp, 'n.harness.json')
    expect(await run('new', file)).toBe(0) // a library is optional for new
    expect(await run('apply', file, rec('ops', []))).toBe(1)
    expect(err.join('')).toMatch(/no parts library folder — pass --library or set HARNESS_LIBRARY/)
    err = []
    expect(await run('library', 'search', 'x')).toBe(1)
    expect(err.join('')).toMatch(/no parts library folder/)
  })

  it('library dir: the folder, where it came from, and whether it exists', async () => {
    const lib = join(tmp, 'lib')
    expect(await main(['library', 'dir', '--library', lib, '--json'], io())).toBe(0)
    expect(json()).toEqual({ dir: lib, source: '--library', exists: false })
    mkdirSync(lib)
    expect(await main(['library', 'dir', '--json'], io({ HARNESS_LIBRARY: lib }))).toBe(0)
    expect(json()).toEqual({ dir: lib, source: 'HARNESS_LIBRARY', exists: true })
    const settings = join(tmp, 'Library', 'Application Support', 'harness-editor', 'settings.json')
    mkdirSync(join(settings, '..'), { recursive: true })
    writeFileSync(settings, JSON.stringify({ partsLibraryDir: lib }))
    out = []
    expect(await run('library', 'dir')).toBe(0)
    expect(out.join('\n')).toBe(`${lib}\nfrom: ${settings}\nexists`)
  })

  it('library dir with nothing configured refuses (JSON on stdout with --json)', async () => {
    expect(await run('library', 'dir', '--json')).toBe(1)
    expect(json()).toEqual({ ok: false, errors: ['no parts library folder — pass --library or set HARNESS_LIBRARY'] })
    expect(await run('library', 'dir', 'extra')).toBe(2)
  })

  it('a library folder that does not exist is refused by apply and every library subcommand, and nothing is created', async () => {
    const missing = join(tmp, 'no-such-lib')
    const file = join(tmp, 'm.harness.json')
    const want = `parts library folder ${missing} does not exist`
    expect(await run('apply', file, rec('ops', []), '--create', '--library', missing, '--json')).toBe(1)
    expect(json()).toEqual({ ok: false, errors: [want] })
    expect(existsSync(file)).toBe(false)
    const part = rec('p', full(newLibraryPart('pin', 'PIN-1')))
    for (const args of [['put', part], ['show', 'PIN-1'], ['search', 'x']]) {
      out = []
      expect(await run('library', ...args, '--library', missing, '--json')).toBe(1)
      expect(json()).toEqual({ ok: false, errors: [want] })
    }
    expect(existsSync(missing)).toBe(false)
  })

  it('library show / search on an unreadable record file: "present but unreadable", listed apart from hits', async () => {
    const lib = await buildLibrary()
    writeFileSync(join(lib, 'parts', 'SEAL-2.json'), '{"partNumber": "SEAL-2"')
    expect(await run('library', 'show', 'SEAL-2', '--library', lib, '--json')).toBe(1)
    expect(json()).toEqual({ ok: false, errors: ['SEAL-2: present but unreadable: not valid JSON'] })
    expect(await run('library', 'show', 'SEAL-9', '--library', lib, '--json')).toBe(1)
    expect(json()).toEqual({ ok: false, errors: ['SEAL-9: not in library'] })
    expect(await run('library', 'search', 'PIN', '--library', lib, '--json')).toBe(0)
    expect(json()).toMatchObject({ hits: [{ partNumber: 'PIN-1' }], unreadable: [{ file: 'SEAL-2.json', error: 'not valid JSON' }] })
    out = []
    expect(await run('library', 'search', 'PIN', '--library', lib)).toBe(0)
    expect(out.join('\n')).toContain('unreadable record files (not searched):\n  SEAL-2.json: not valid JSON')
  })

  it('check with a library folder that does not exist: incompleteParts null and a note', async () => {
    const file = join(tmp, 'n.harness.json')
    await run('new', file)
    const missing = join(tmp, 'no-such-lib')
    out = []
    expect(await run('check', file, '--library', missing, '--json')).toBe(0)
    const r = json()
    expect(r.incompleteParts).toBeNull()
    expect(r.notes).toEqual([`parts library folder ${missing} does not exist; incomplete parts were not computed`])
    out = []
    expect(await run('check', file, '--library', missing)).toBe(0)
    expect(out.join('')).toContain(`note: parts library folder ${missing} does not exist`)
  })

  it('a library that cannot be listed is refused with the reason by every command that reads it', async () => {
    const lib = join(tmp, 'lib')
    mkdirSync(lib)
    writeFileSync(join(lib, 'parts'), 'a file')
    const file = join(tmp, 'm.harness.json')
    const { doc } = generatedFixture()
    writeFileSync(file, serializeDocument(doc))
    const before = readFileSync(file, 'utf8')
    for (const args of [
      ['apply', file, rec('ops', [{ op: 'circuit-unplace', unit: 'K1' }])],
      ['check', file],
      ['show', file],
      ['library', 'show', 'PIN-1'],
      ['library', 'search', 'x']
    ]) {
      out = []
      expect(await run(...args, '--library', lib, '--json'), args.join(' ')).toBe(1)
      expect(json()).toEqual({ ok: false, errors: [expect.stringContaining(`cannot open parts library ${lib}: ENOTDIR`)] })
    }
    expect(readFileSync(file, 'utf8')).toBe(before)
    // One without the folder of its records has none yet.
    rmSync(join(lib, 'parts'))
    expect(await run('library', 'search', 'x', '--library', lib, '--json')).toBe(0)
    expect(await run('check', file, '--library', lib, '--json')).toBe(0)
    expect(json().incompleteParts).toContainEqual({ partNumber: 'EX-PLC', reasons: ['EX-PLC: not in library'] })
  })

  it('check without a library still reports and says the incomplete list is unavailable', async () => {
    const file = join(tmp, 'n.harness.json')
    await run('new', file)
    out = []
    expect(await run('check', file)).toBe(0)
    expect(out.join('')).toMatch(/incomplete parts: unavailable/)
    out = []
    expect(await run('check', file, '--json')).toBe(0)
    expect(json().incompleteParts).toBeNull()
  })

  it('check lists incomplete parts (information, exit 0)', async () => {
    const lib = await buildLibrary()
    const file = join(tmp, 'h.harness.json')
    await run('new', file)
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    doc.splices.push({ id: 's1', designator: 'SP1', kind: 'butt', part: { partNumber: 'GHOST' } })
    writeFileSync(file, JSON.stringify(doc))
    out = []
    const code = await run('check', file, '--library', lib, '--json')
    expect(code).toBe(0)
    expect(json().incompleteParts).toEqual([{ partNumber: 'GHOST', reasons: ['GHOST: not in library'] }])
  })

  it('show: bodies by designator with part numbers, wire count, cables', async () => {
    const lib = await buildLibrary()
    const file = join(tmp, 'h.harness.json')
    await run('new', file)
    stdin = JSON.stringify([
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'place', kind: 'connector', partNumber: 'HSG-2' },
      { op: 'wire', from: 'X1:1', to: 'X2:1', partNumber: 'W-05', color: 'RD' }
    ])
    await run('apply', file, '-', '--library', lib)
    out = []
    expect(await run('show', file, '--json')).toBe(0)
    expect(json()).toMatchObject({ bodies: [{ designator: 'X1', partNumber: 'HSG-2' }, { designator: 'X2' }], wireCount: 1, cables: [] })
    out = []
    expect(await run('show', file)).toBe(0)
    expect(out.join('')).toMatch(/X1\s+connector\s+HSG-2/)
    expect(out.join('')).toMatch(/wires: 1/)
  })

  it('library show/search are wired through', async () => {
    const lib = await buildLibrary()
    out = []
    expect(await run('library', 'search', 'hsg', '--library', lib)).toBe(0)
    expect(out.join('')).toContain('HSG-2')
    out = []
    expect(await run('library', 'show', 'HSG-2', '--library', lib, '--json')).toBe(0)
    expect(json()).toMatchObject({ part: { partNumber: 'HSG-2' }, hasDatasheet: true, hasPicture: false, incomplete: [] })
    expect(await run('library', 'show', 'ZZZ', '--library', lib)).toBe(1)
  })

  it('library put --picture adds a picture to the part; show says so', async () => {
    const lib = await buildLibrary()
    const png = join(tmp, 'photo.png')
    const head = Buffer.alloc(24)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
    head.writeUInt32BE(8, 16)
    head.writeUInt32BE(6, 20)
    writeFileSync(png, head)
    const wire = full(newLibraryPart('wire', 'W-05'))
    wire.wire = { gauge: mm05 }
    expect(await run('library', 'put', rec('wire2', wire), '--picture', png, '--library', lib)).toBe(0)
    expect(existsSync(join(lib, 'images', 'W-05.png'))).toBe(true)
    out = []
    expect(await run('library', 'show', 'W-05', '--library', lib)).toBe(0)
    expect(out.join('')).toContain('picture: yes')
  })

  it('library put says which terminals the circuit block leaves out', async () => {
    const lib = await buildLibrary()
    const device = full(newLibraryPart('connector', 'HSG-2'))
    device.connector = {
      cavities: ['1', 'E1', '2', 'E2'].map((position) => ({ position })),
      circuit: { units: [{ key: 'c', symbol: 'nc', pins: { '1': '1', '2': '2' } }] }
    }
    out = []
    expect(await run('library', 'put', rec('device', device), '--library', lib)).toBe(0)
    expect(out).toEqual(['replaced HSG-2\nnot in a unit, drawn as a box: E1, E2'])
    out = []
    expect(await run('library', 'put', rec('device', device), '--library', lib, '--json')).toBe(0)
    expect(json()).toEqual({ ok: true, partNumber: 'HSG-2', created: false, problems: [], notInUnit: ['E1', 'E2'] })
  })

  it('check on a missing file exits 1 with "cannot open"; new refuses an existing file', async () => {
    expect(await run('check', join(tmp, 'missing.json'))).toBe(1)
    expect(err.join('')).toContain('cannot open')
    const f = join(tmp, 'x.json')
    await run('new', f)
    err = []
    expect(await run('new', f)).toBe(1)
    expect(err.join('')).toContain('already exists')
  })

  it('unknown command exits 2; missing args exit 2; usage lists the commands', async () => {
    expect(await run('frobnicate')).toBe(2)
    expect(await run('check')).toBe(2)
    expect(await run('apply', 'a')).toBe(2)
    expect(USAGE).toMatch(/new <file>/)
    expect(USAGE).toMatch(/check <file>/)
  })

  it('--json refusals print one {ok:false, errors} object on stdout with exit 1', async () => {
    const f = join(tmp, 'j.harness.json')
    await run('new', f)
    const cases: string[][] = [
      ['library', 'put', rec('r', {}), '--json'],
      ['library', 'show', 'X', '--json'],
      ['library', 'search', 'x', '--json'],
      ['apply', f, rec('o', []), '--json'],
      ['check', join(tmp, 'missing.json'), '--json'],
      ['new', f, '--json']
    ]
    for (const argv of cases) {
      out = []
      err = []
      const code = await run(...argv)
      expect(code, argv.join(' ')).toBe(1)
      expect(out, argv.join(' ')).toHaveLength(1)
      const o = JSON.parse(out[0])
      expect(o.ok).toBe(false)
      expect(o.errors.length).toBeGreaterThan(0)
      expect(err).toEqual([])
    }
  })

  it('check reports a body placed off the pinned drawing sheet as an outside-sheet finding', async () => {
    const f = join(tmp, 'off.harness.json')
    await run('new', f)
    const doc = JSON.parse(readFileSync(f, 'utf8'))
    // The CLI never writes sheetOrigin; without one the plan frames the content
    // and nothing can be outside, so pin the sheet here (A3 landscape from 0,0).
    doc.drawing.sheetOrigin = { x: 0, y: 0 }
    doc.connectors.push(
      { id: 'c-in', designator: 'X1', cavities: [] },
      { id: 'c-off', designator: 'X9', cavities: [] }
    )
    doc.placements.push({ refId: 'c-in', pos: { x: 100, y: 100 } }, { refId: 'c-off', pos: { x: 5000, y: 100 } })
    writeFileSync(f, JSON.stringify(doc))
    out = []
    expect(await run('check', f, '--json')).toBe(0)
    const off = json().findings.filter((x: { ruleId: string }) => x.ruleId === 'outside-sheet')
    expect(off).toEqual([expect.objectContaining({ severity: 'warning', message: 'X9 is outside the drawing sheet' })])
    out = []
    await run('check', f)
    expect(out.join('\n')).toMatch(/\[outside-sheet\] X9 is outside the drawing sheet/)
  })

  it('check reports a typed limb length that no longer matches the drawing as segment-length-off-scale', async () => {
    const f = join(tmp, 'typed.harness.json')
    await run('new', f)
    const doc = JSON.parse(readFileSync(f, 'utf8'))
    doc.connectors.push({ id: 'c1', designator: 'X1', cavities: [] }, { id: 'c2', designator: 'X2', cavities: [] })
    doc.placements.push({ refId: 'c1', pos: { x: 0, y: 0 } }, { refId: 'c2', pos: { x: 300, y: 0 } })
    doc.segments.push({ id: 'sg', from: { type: 'body', refId: 'c1' }, to: { type: 'body', refId: 'c2' }, specifiedLengthMm: 450 })
    writeFileSync(f, JSON.stringify(doc))
    out = []
    expect(await run('check', f, '--json')).toBe(0)
    const off = json().findings.filter((x: { ruleId: string }) => x.ruleId === 'segment-length-off-scale')
    expect(off).toEqual([
      {
        ruleId: 'segment-length-off-scale',
        severity: 'warning',
        message: 'Limb typed 450 mm but drawn 300 mm — press an arrow on its label to rescale',
        refs: [{ kind: 'segment', id: 'sg' }]
      }
    ])
    out = []
    await run('check', f)
    expect(out.join('\n')).toMatch(/\[segment-length-off-scale\] Limb typed 450 mm but drawn 300 mm/)
  })

  it('check reads the symbols of a PLC schematic from the library, and draws boxes without one', async () => {
    const { doc, parts, catalog } = circuitFixture()
    const edit = planGenerate(doc, resolveUnits(doc, catalog))
    if ('error' in edit) throw new Error(edit.error)
    edit.apply!(doc)
    const f = join(tmp, 'plc.harness.json')
    writeFileSync(f, serializeDocument(doc))
    const { dir } = await makeLibrary(tmp, parts, [])
    const drawing = async (...library: string[]): Promise<string[]> => {
      out = []
      expect(await run('check', f, '--json', ...library)).toBe(0)
      const { findings } = json() as { findings: { ruleId: string; message: string }[] }
      expect(findings.some((x) => ['outside-sheet', 'overlap', 'unrouted-wire'].includes(x.ruleId))).toBe(false)
      return findings.filter((x) => x.ruleId.startsWith('circuit-')).map((x) => `${x.ruleId}: ${x.message}`)
    }
    expect(await drawing('--library', dir)).toEqual(['circuit-open-terminals: A1: 1 terminal without a wire (I3)'])
    const plain = await drawing()
    expect(plain).toContain(
      'circuit-unknown-unit: K1: the library has no record of EX-CONTACTOR, so it is drawn as a plain box'
    )
    expect(plain).toContain('circuit-cell-conflict: Sheet 1: A1.device and Q1.device overlap.')
    // The text output has them too.
    out = []
    await run('check', f)
    expect(out.join('\n')).toContain(
      '[circuit-wire-not-drawn] Wire W1 XL1 – Q1:1 is not drawn: on sheet 1, Q1:1 is in the same place as A1:24V'
    )
  })

  it('check tells how to lay out a PLC schematic with an operation, not at the window', async () => {
    const f = join(tmp, 'm.harness.json')
    writeFileSync(f, serializeDocument(circuitFixture().doc))
    expect(await run('check', f)).toBe(0)
    expect(out[0]).toContain('[circuit-wire-not-drawn] Nothing is placed yet. Run the circuit-generate operation.')
    expect(out[0]).not.toContain('Press')
  })

  it('new --type sets the drawing type; formboard is the default and leaves no trace', async () => {
    const made = async (name: string, ...type: string[]): Promise<string> => {
      const f = join(tmp, `${name}.harness.json`)
      expect(await run('new', f, ...type), err.join('')).toBe(0)
      return readFileSync(f, 'utf8')
    }
    expect(JSON.parse(await made('c', '--type', 'circuit')).drawing.type).toBe('circuit')
    // Ids are random, so compare the drawing section, where the type is.
    const plain = JSON.parse(await made('plain')).drawing
    expect(plain).not.toHaveProperty('type')
    expect(JSON.parse(await made('f', '--type', 'formboard')).drawing).toEqual(plain)

    const f = join(tmp, 'plan.harness.json')
    expect(await run('new', f, '--type', 'plan')).toBe(2)
    expect(err.join('')).toContain("--type must be formboard or circuit, not 'plan'")
    expect(await run('new', f, '--type')).toBe(2)
    expect(existsSync(f)).toBe(false)
  })

  describe('show of a PLC schematic', () => {
    /** The fixture on disk after `mutate`, and its library. */
    const onDisk = async (mutate: (d: HarnessDocument) => void = () => {}): Promise<{ f: string; dir: string }> => {
      const { doc, parts } = generatedFixture()
      mutate(doc)
      const f = join(tmp, 'plc.harness.json')
      writeFileSync(f, serializeDocument(doc))
      return { f, dir: (await makeLibrary(tmp, parts, [])).dir }
    }
    const shown = async (...argv: string[]): Promise<string> => {
      out = []
      expect(await run('show', ...argv), err.join('')).toBe(0)
      return out.join('\n')
    }

    it('--json: rails, sheets with their units, and what has wires but no place', async () => {
      const { f, dir } = await onDisk((d) => {
        d.circuit!.placements = d.circuit!.placements.filter((p) => p.unit !== 'coil')
        delete d.circuit!.sheets[3].title
      })
      const r = JSON.parse(await shown(f, '--json', '--library', dir))
      expect(Object.keys(r)).toEqual(['bodies', 'wireCount', 'cables', 'circuit'])
      const at = (unit: string, column: number, row: number) => ({ unit, column, row })
      expect(r.circuit).toEqual({
        rails: [
          { name: 'L1', side: 'top', splices: ['XL1'] },
          { name: 'L2', side: 'top', splices: ['XL2'] },
          { name: 'L3', side: 'top', splices: ['XL3'] },
          { name: '+24 V', side: 'top', splices: ['XP1', 'XP2'] },
          { name: 'PE', side: 'bottom', splices: ['XPE'] },
          { name: '0 V', side: 'bottom', splices: ['XM1'] }
        ],
        sheets: [
          {
            number: 1,
            title: 'Supply',
            units: [
              at('A1.supply', 0, 0),
              at('Q1.main', 1, 0),
              at('K1.main', 1, 1),
              at('U1.power', 2, 0),
              at('M1.motor', 2, 1),
              at('CBL1.shield:a', 4, 0)
            ]
          },
          { number: 2, title: 'Inputs A1', units: [at('S1.b', 0, 0), at('A1.i1', 0, 1), at('B1.s', 1, 0), at('A1.i2', 1, 1)] },
          { number: 3, title: 'Outputs A1', units: [at('A1.q1', 0, 0), at('A1.q2', 1, 0)] },
          { number: 4, units: [at('K1.aux', 0, 0), at('U1.ctrl', 1, 0), at('H1.device', 2, 0)] }
        ],
        unplaced: ['K1.coil']
      })
    })

    it('text: the same, after what every harness shows', async () => {
      const { f, dir } = await onDisk((d) => {
        d.circuit!.placements = d.circuit!.placements.filter((p) => !p.unit.startsWith('q') && !p.unit.startsWith('i'))
        d.circuit!.rails = d.circuit!.rails.slice(3)
        delete d.circuit!.sheets[1].title
      })
      expect((await shown(f, '--library', dir)).split('\n').slice(-24)).toEqual([
        'wires: 33',
        'cables: CBL1 (EX-CABLE, 4 cores)',
        'drawing type: PLC schematic',
        'rails:',
        '  +24 V  top     XP1, XP2',
        '  PE     bottom  XPE',
        '  0 V    bottom  XM1',
        'sheet 1, Supply:',
        '  column 0  row 0  A1.supply',
        '  column 1  row 0  Q1.main',
        '  column 1  row 1  K1.main',
        '  column 2  row 0  U1.power',
        '  column 2  row 1  M1.motor',
        '  column 4  row 0  CBL1.shield:a',
        'sheet 2:',
        '  column 0  row 0  S1.b',
        '  column 1  row 0  B1.s',
        'sheet 3, Outputs A1:',
        '  column 0  row 1  K1.coil',
        'sheet 4, Other:',
        '  column 0  row 0  K1.aux',
        '  column 1  row 0  U1.ctrl',
        '  column 2  row 0  H1.device',
        'wired but not placed: A1.i1, A1.i2, A1.q1, A1.q2, XL1, XL2, XL3'
      ])
    })

    it('says that there is no layout yet', async () => {
      const f = join(tmp, 'new.harness.json')
      await run('new', f, '--type', 'circuit')
      expect((await shown(f)).split('\n')).toEqual([
        'note: no parts library folder — pass --library or set HARNESS_LIBRARY; every device counts as one box',
        '(no bodies)',
        'wires: 0',
        'cables: none',
        'drawing type: PLC schematic',
        'rails: none',
        'sheets: none',
        'wired but not placed: none'
      ])
    })

    it('without the library keeps the stored names, and says that units are not known', async () => {
      const { f, dir } = await onDisk((d) => {
        d.circuit!.placements = d.circuit!.placements.filter((p) => p.ownerId !== 'conn-S1')
      })
      const full = JSON.parse(await shown(f, '--json', '--library', dir))
      const none = JSON.parse(await shown(f, '--json'))
      expect(none.circuit.sheets).toEqual(full.circuit.sheets)
      expect([full.circuit.unplaced, none.circuit.unplaced]).toEqual([['S1.b'], ['S1.device']])
      expect(full).not.toHaveProperty('notes')
      expect(none.notes).toEqual([expect.stringMatching(/^no parts library folder .*; every device counts as one box$/)])
      const gone = JSON.parse(await shown(f, '--json', '--library', join(tmp, 'gone')))
      expect(gone.notes).toEqual([`parts library folder ${join(tmp, 'gone')} does not exist; every device counts as one box`])
    })

    it('for a formboard nothing is added, whatever layout the file keeps', async () => {
      const { f, dir } = await onDisk((d) => void delete d.drawing.type)
      expect(Object.keys(JSON.parse(await shown(f, '--json', '--library', dir)))).toEqual(['bodies', 'wireCount', 'cables'])
      expect(await shown(f)).toMatch(/cables: CBL1 \(EX-CABLE, 4 cores\)$/)
      // It does not even ask for the library.
      expect(await shown(f, '--library', join(tmp, 'gone'))).toBe(await shown(f, '--library', dir))
    })
  })

  it('the help names every operation of a schematic, and its limits', () => {
    for (const op of ['drawing-type', 'rail', 'circuit-generate', 'circuit-place', 'circuit-unplace', 'circuit-sheet'])
      expect(USAGE).toContain(`"op":"${op}"`)
    expect(USAGE).toContain('--type')
    // The examples are ops the grammar takes.
    const examples = USAGE.split('\n').flatMap((l) => /^\s+(\{"op":.*?\})(\s|$)/.exec(l)?.[1] ?? [])
    expect(examples.length).toBeGreaterThanOrEqual(6)
    expect(parseOps(examples.map((e) => JSON.parse(e)))).toHaveLength(examples.length)
  })

  it('check reports what the editor would repair', async () => {
    const f = join(tmp, 'rep.harness.json')
    await run('new', f)
    const doc = JSON.parse(readFileSync(f, 'utf8'))
    doc.wireRoutes.push({ wireId: 'ghost', segmentIds: [] })
    writeFileSync(f, JSON.stringify(doc))
    out = []
    expect(await run('check', f, '--json')).toBe(0)
    expect(json().repairs).toEqual([expect.stringContaining('ghost')])
    expect(json().migrated).toEqual([])
    out = []
    await run('check', f)
    expect(out.join('')).toMatch(/would repair this file on open: .*ghost/)
  })

  it('unknown flag exits 2; --help/-h after a command prints usage with exit 0', async () => {
    expect(await run('check', 'f', '--bogus')).toBe(2)
    out = []
    expect(await run('check', '-h')).toBe(0)
    expect(out.join('')).toContain('Usage:')
    out = []
    expect(await run('library', 'put', '--help')).toBe(0)
    expect(out.join('')).toContain('Usage:')
  })
})
