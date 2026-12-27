import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { circuitFixture, generatedFixture } from '../shared/circuit/fixture'
import { circuitEmptyReason } from '../shared/circuit/layout'
import { demoDocument } from '../shared/model/document'
import type { HarnessDocument } from '../shared/model/schema'
import { serializeDocument } from '../shared/model/serialize'
import type { LibraryPart } from '../shared/parts/librarySchema'
import { runHeadlessExport, type HeadlessExportRequest } from './headlessExport'
import { libraryPictures } from './libraryPictures'
import { ensureLibraryDirs, writePart } from './partsLibrary'
import { renderExportToPdf } from './pdf'

// `pdf.ts` needs Electron: here its input is what the tests look at.
vi.mock('./pdf', () => ({ renderExportToPdf: vi.fn(() => Promise.resolve(new Uint8Array([37, 80, 68, 70]))) }))
vi.mock('./libraryPictures', async (original) => {
  const real = await original<typeof import('./libraryPictures')>()
  return { libraryPictures: vi.fn(real.libraryPictures) }
})

let dir: string
let library: string
beforeEach(async () => {
  vi.clearAllMocks()
  dir = await mkdtemp(join(tmpdir(), 'export-'))
  library = join(dir, 'library')
  await ensureLibraryDirs(library)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const addParts = async (parts: LibraryPart[]): Promise<void> => {
  for (const p of parts) await writePart(library, p)
}

/** Exports `doc` as `m.harness.json`, with the test's library unless `req` names another. */
async function run(doc: HarnessDocument, req: Partial<HeadlessExportRequest> = {}) {
  const input = join(dir, 'm.harness.json')
  await writeFile(input, serializeDocument(doc))
  return runHeadlessExport({ input, tileA4: false, library, ...req }, undefined)
}
const printed = () => vi.mocked(renderExportToPdf).mock.calls[0][0].parts
const roll = { paper: 'Plotter297', orientation: 'landscape', lengthMm: 1000 } as const

describe('the headless export of a PLC schematic', () => {
  it('prints the A3 sheets with the symbols and the logo of the library, then the A4 pages', async () => {
    const { doc, parts } = generatedFixture()
    await addParts(parts)
    await writeFile(join(library, 'branding', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const result = await run(doc)

    expect(result).toEqual({ ok: true, file: join(dir, 'm-drawing-set.pdf'), pages: 9, warnings: [] })
    expect(await readFile(result.file, 'utf8')).toBe('%PDF')
    expect(printed().map((p) => [p.widthMm, p.heightMm])).toEqual([[420, 297], [297, 210]])
    expect(printed()[0].html.split('class="page"')).toHaveLength(5)
    expect(printed()[0].html).toContain('data:image/svg+xml;base64,')
    expect(printed()[0].html).toContain('>-A1<')
  })

  it('names each wire that is not drawn, what is wrong with the sheets, and each part without a record', async () => {
    const { doc, parts } = generatedFixture()
    await addParts(parts.filter((p) => p.partNumber !== 'EX-LAMP' && p.partNumber !== 'EX-MOTOR'))
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
    const { warnings } = await run(doc)

    expect(warnings).toContain('Wire W21 A1:Q1 – K1:A1 is not drawn: K1.coil has no place on a sheet')
    expect(warnings).toContain('Wire W22 K1:A2 – XM1 is not drawn: K1.coil has no place on a sheet')
    expect(warnings).toContain('K1.coil has wires, but no place on a sheet')
    expect(warnings.at(-1)).toBe('No symbol for: EX-MOTOR, EX-LAMP')
    expect(warnings.filter((w) => w.startsWith('No symbol for'))).toHaveLength(1)
  })

  it('exports plain boxes without a library', async () => {
    const { warnings } = await run(generatedFixture().doc, { library: '' })
    expect(warnings[0]).toBe('no parts library: exported with plain boxes and no logo')
    expect(warnings).toContain('K1: the library has no record of EX-CONTACTOR, so it is drawn as a plain box')
    expect(warnings.join()).not.toContain('picture')
  })

  it('names each record file it cannot read, before what follows from it', async () => {
    const { doc, parts } = generatedFixture()
    await addParts(parts)
    await writeFile(join(library, 'parts', 'EX-CONTACTOR.json'), '{ "partNumber": ')
    await writeFile(join(library, 'parts', 'EX-OTHER.json'), '{}')
    const { warnings } = await run(doc)
    expect(warnings[0]).toMatch(/^parts library: cannot read EX-CONTACTOR\.json: .+/)
    expect(warnings[1]).toMatch(/^parts library: cannot read EX-OTHER\.json: .+/)
    expect(warnings.filter((w) => w.startsWith('parts library:'))).toHaveLength(2)
    expect(warnings.at(-1)).toBe('No symbol for: EX-CONTACTOR')
  })

  it('refuses a library that cannot be listed, as every device would be a box', async () => {
    await rm(join(library, 'parts'), { recursive: true, force: true })
    await writeFile(join(library, 'parts'), 'a file')
    await expect(run(generatedFixture().doc)).rejects.toThrow(`cannot open parts library ${library}: ENOTDIR`)
    expect(renderExportToPdf).not.toHaveBeenCalled()
  })

  it('names a library folder that is not there', async () => {
    const { warnings } = await run(generatedFixture().doc, { library: join(dir, 'libary') })
    expect(warnings[0]).toMatch(/^parts library: cannot read .+: ENOENT/)
    expect(warnings[0]).toContain(join(dir, 'libary', 'parts'))
  })

  it('loads no part pictures', async () => {
    const { doc, parts } = generatedFixture()
    await addParts(parts)
    await run(doc)
    expect(libraryPictures).not.toHaveBeenCalled()
    delete doc.drawing.type
    await run(doc)
    expect(libraryPictures).toHaveBeenCalledOnce()
  })

  it('is never tiled on A4, whatever the sheet of its formboard', async () => {
    const { doc, parts } = generatedFixture()
    await addParts(parts)
    doc.drawing.sheet = { ...roll }
    const { file, warnings } = await run(doc, { tileA4: true })
    expect(warnings).toEqual(['--tile-a4 does not apply to a PLC schematic; exported untiled'])
    expect(file).toBe(join(dir, 'm-drawing-set.pdf'))
    for (const p of printed()) expect(p).not.toHaveProperty('tileA4')
  })

  it('refuses a schematic with nothing to draw, and writes no file', async () => {
    const { doc, parts } = circuitFixture()
    await addParts(parts)
    await expect(run(doc)).rejects.toThrow(circuitEmptyReason(doc, 'command')!)
    expect(renderExportToPdf).not.toHaveBeenCalled()
    expect((await readdir(dir)).sort()).toEqual(['library', 'm.harness.json'])
  })
})

describe('the headless export of a formboard', () => {
  it('prints the drawing page on its sheet, with the warnings of the board', async () => {
    const doc = demoDocument()
    doc.drawing.sheetOrigin = { x: 0, y: 20 }
    doc.drawing.blocks = { pinout: { 'conn-x1': { x: 340, y: 50 } } }
    const { warnings } = await run(doc, { library: '' })
    expect(warnings[0]).toBe('no parts library: exported without part pictures, face views or logo')
    expect(warnings.some((w) => w.includes(' overlaps '))).toBe(true)
    expect(printed()[0].html.split('class="page"')).toHaveLength(2)
  })

  it('says nothing of a record file it cannot read', async () => {
    const doc = demoDocument()
    const before = (await run(doc)).warnings
    await writeFile(join(library, 'parts', 'EX-CONTACTOR.json'), '{')
    expect((await run(doc)).warnings).toEqual(before)
  })

  it('is tiled on A4 when its sheet is the 297 mm roll', async () => {
    const doc = demoDocument()
    const untiled = await run(doc, { tileA4: true })
    expect(untiled.warnings).toContain('--tile-a4 applies to the 297 mm roll only; exported untiled')
    expect(printed().map((p) => p.tileA4)).toEqual([undefined, undefined])

    vi.clearAllMocks()
    doc.drawing.sheet = { ...roll }
    const tiled = await run(doc, { tileA4: true })
    expect(tiled.file).toBe(join(dir, 'm-drawing-set-A4.pdf'))
    expect(printed().map((p) => p.tileA4)).toEqual([true, undefined])
  })
})
