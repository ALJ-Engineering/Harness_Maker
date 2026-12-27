import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { newLibraryPart } from '@shared/parts/librarySchema'
import { SPECS } from '../../cli/ops'
import { full, makeLibrary } from '../../cli/testLibrary'
import { DOCUMENT_TOOLS, DOCUMENT_TOOL_ARGS, LAYOUT_SPECS } from '../../renderer/src/mcp/tools'
import { LAYOUT_SCHEMAS, OP_SCHEMAS, TOOLS, runLibraryTool } from './tools'

type Spec = Record<string, [boolean, unknown]>
const fields = (spec: Spec) => Object.keys(spec).sort()
const required = (spec: Spec) => Object.entries(spec).filter(([, [r]]) => r).map(([k]) => k).sort()

/** A schema's fields and required list match a CLI-style field table. */
function expectSameShape(schema: { properties: Record<string, object>; required?: string[] }, spec: Spec): void {
  expect(Object.keys(schema.properties).sort()).toEqual(fields(spec))
  expect([...(schema.required ?? [])].sort()).toEqual(required(spec))
}

describe('tool table', () => {
  it('apply_ops schemas match the CLI grammar, op by op', () => {
    expect(Object.keys(OP_SCHEMAS).sort()).toEqual(Object.keys(SPECS).sort())
    for (const [op, spec] of Object.entries(SPECS)) expectSameShape(OP_SCHEMAS[op as keyof typeof SPECS], spec)
  })

  it('apply_ops describes every op', () => {
    const { description } = TOOLS.find((t) => t.name === 'apply_ops')!
    for (const op of Object.keys(SPECS)) expect(description).toContain(`\n- ${op}`)
  })

  it('edit_layout schemas match the layout grammar', () => {
    expect(Object.keys(LAYOUT_SCHEMAS).sort()).toEqual(Object.keys(LAYOUT_SPECS).sort())
    for (const [op, spec] of Object.entries(LAYOUT_SPECS)) expectSameShape(LAYOUT_SCHEMAS[op], spec)
  })

  it('the renderer runs exactly the renderer tools, with the arguments their schemas name', () => {
    const renderer = TOOLS.filter((t) => t.runsIn === 'renderer')
    expect(renderer.map((t) => t.name).sort()).toEqual([...DOCUMENT_TOOLS].sort())
    for (const t of renderer) expectSameShape(t.inputSchema, DOCUMENT_TOOL_ARGS[t.name])
  })

  it('tool names are unique', () => {
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length)
  })
})

describe('library tools (main)', () => {
  let tmp: string
  let dir: string
  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'harness-mcp-lib-'))
    const hsg = full(newLibraryPart('connector', 'HSG-2'))
    hsg.connector = { cavities: [{ position: '1' }, { position: '2' }] }
    dir = (await makeLibrary(tmp, [hsg, newLibraryPart('pin', 'PIN-X')], ['HSG-2'])).dir
  })
  afterEach(() => rmSync(tmp, { recursive: true, force: true }))

  it('library_search and library_show read the folder', async () => {
    const s = await runLibraryTool('library_search', { text: 'hsg' }, dir)
    expect(s).toMatchObject({ ok: true, result: { hits: [{ partNumber: 'HSG-2', complete: true }] } })
    const show = await runLibraryTool('library_show', { partNumber: 'PIN-X' }, dir)
    expect(show).toMatchObject({ ok: true, result: { hasDatasheet: false } })
    expect((show as { result: { incomplete: string[] } }).result.incomplete.length).toBeGreaterThan(0)
    expect(await runLibraryTool('library_show', { partNumber: 'NOPE' }, dir)).toEqual({
      ok: false,
      errors: ["no record 'NOPE' in the parts library"]
    })
  })

  it('library_put writes a complete record and refuses an incomplete one', async () => {
    const pin = full(newLibraryPart('pin', 'PIN-2'))
    const pdf = join(tmp, 'stub-datasheet.pdf') // written by makeLibrary
    expect(await runLibraryTool('library_put', { record: pin, datasheet: pdf }, dir)).toEqual({
      ok: true,
      result: { partNumber: 'PIN-2', created: true }
    })
    const r = await runLibraryTool('library_put', { record: full(newLibraryPart('pin', 'PIN-3')) }, dir)
    expect(r.ok).toBe(false)
    expect(await runLibraryTool('library_show', { partNumber: 'PIN-3' }, dir)).toMatchObject({ ok: false })
  })

  it('library_put says which terminals the circuit block leaves out', async () => {
    const device = full(newLibraryPart('connector', 'HSG-9'))
    device.connector = {
      cavities: ['1', 'E1', '2', 'E2'].map((position) => ({ position })),
      circuit: { units: [{ key: 'c', symbol: 'nc', pins: { '1': '1', '2': '2' } }] }
    }
    expect(await runLibraryTool('library_put', { record: device, datasheet: join(tmp, 'stub-datasheet.pdf') }, dir)).toEqual({
      ok: true,
      result: { partNumber: 'HSG-9', created: true, notInUnit: ['E1', 'E2'] }
    })
    expect(TOOLS.find((t) => t.name === 'library_put')!.description).toContain('notInUnit')
  })

  it('library_put takes a picture: a PNG lands in images/, a non-image is refused', async () => {
    const pin = full(newLibraryPart('pin', 'PIN-2'))
    const pdf = join(tmp, 'stub-datasheet.pdf')
    const png = join(tmp, 'photo.png')
    const head = Buffer.alloc(24)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
    head.writeUInt32BE(8, 16)
    head.writeUInt32BE(6, 20)
    writeFileSync(png, head)
    expect((await runLibraryTool('library_put', { record: pin, datasheet: pdf, picture: png }, dir)).ok).toBe(true)
    expect(existsSync(join(dir, 'images', 'PIN-2.png'))).toBe(true)
    expect(await runLibraryTool('library_show', { partNumber: 'PIN-2' }, dir)).toMatchObject({ ok: true, result: { hasPicture: true } })

    const gif = join(tmp, 'photo.gif')
    writeFileSync(gif, 'GIF89a')
    const pin4 = full(newLibraryPart('pin', 'PIN-4'))
    expect(await runLibraryTool('library_put', { record: pin4, datasheet: pdf, picture: gif }, dir)).toEqual({
      ok: false,
      errors: ['PIN-4: picture: Not a PNG or JPEG image']
    })
    expect(await runLibraryTool('library_put', { record: pin4, picture: 7 }, dir)).toEqual({
      ok: false,
      errors: ["arguments: 'picture' must be a non-empty string"]
    })
  })

  it('refuses without a library folder, or with one that does not exist', async () => {
    expect((await runLibraryTool('library_search', { text: 'x' }, undefined)).ok).toBe(false)
    expect(await runLibraryTool('library_search', { text: 'x' }, join(tmp, 'gone'))).toEqual({
      ok: false,
      errors: [`parts library folder ${join(tmp, 'gone')} does not exist`]
    })
  })

  it('refuses a library that cannot be listed, with the reason alone', async () => {
    const odd = join(tmp, 'odd')
    mkdirSync(odd)
    writeFileSync(join(odd, 'parts'), 'a file')
    for (const [tool, args] of [
      ['library_search', { text: 'x' }],
      ['library_show', { partNumber: 'PIN-1' }],
      ['library_put', { record: full(newLibraryPart('pin', 'PIN-1')) }]
    ] as const)
      expect(await runLibraryTool(tool, args, odd)).toEqual({
        ok: false,
        errors: [expect.stringMatching(new RegExp(`^cannot open parts library ${odd}: ENOTDIR`))]
      })
  })

  it('checks arguments like the document tools', async () => {
    expect(await runLibraryTool('library_put', { record: [] }, dir)).toEqual({ ok: false, errors: ["arguments: 'record' must be an object"] })
    expect(await runLibraryTool('library_search', {}, dir)).toEqual({ ok: false, errors: ["arguments: missing 'text'"] })
  })
})
