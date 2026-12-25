import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildExport, loadFromText, withDataUris, skippedPictureLine, useFileOps } from './fileOps'
import { useHarnessStore } from './store'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { circuitEmptyReason } from '@shared/circuit/layout'
import type { HarnessDocument } from '@shared/model/schema'
import { serializeDocument } from '@shared/model/serialize'
import { demoDocument } from '@shared/model/document'
import { DocumentParseError } from '@shared/model/serialize'

/** A pre-session-11 save: the label still points at a segment that was GC'd. */
function oldFileText(): string {
  const d = demoDocument()
  d.labels = [
    { id: 'l1', target: { type: 'branch', segmentId: 'seg-deleted' }, kind: 'flag', text: 'X', pos: { x: 0, y: 0 } }
  ]
  return serializeDocument(d)
}

describe('loadFromText — the open() pipeline', () => {
  it('a clean file loads with no repairs and no on-disk baseline', () => {
    const text = serializeDocument(demoDocument())
    const { doc, load } = loadFromText(text)
    expect(load.repairs).toEqual([])
    expect(load.onDiskDoc).toBeUndefined() // nothing to be dirty against
    expect(serializeDocument(doc)).toBe(text)
  })

  it('an old file is repaired, and the UNREPAIRED document is kept as the baseline', () => {
    const text = oldFileText()
    const { doc, load } = loadFromText(text)
    expect(load.repairs.map((r) => r.kind)).toEqual(['dangling-label-target'])
    expect(doc.labels).toEqual([])
    expect(load.onDiskDoc).toBeDefined()
    expect(serializeDocument(load.onDiskDoc!)).toBe(text) // exactly what is on disk
  })

  it('keeps a field that the program does not know, also one called layout, and the file still exports', () => {
    const text = serializeDocument({ ...demoDocument(), layout: {} } as HarnessDocument)
    const { doc } = loadFromText(text)
    expect('layout' in doc).toBe(true)
    expect(buildExport(doc).pageCount).toBe(buildExport(demoDocument()).pageCount)
  })

  it('propagates a parse error', () => {
    expect(() => loadFromText('not json')).toThrow(DocumentParseError)
  })
})

describe('withDataUris — the print-window image swap', () => {
  it('swaps hrefs for data URLs and drops images that have none', () => {
    const images = {
      A: { href: 'parts-image://img/A', pxW: 1, pxH: 2 },
      B: { href: 'parts-image://img/B', pxW: 3, pxH: 4 }
    }
    expect(withDataUris(images, { A: 'data:image/png;base64,xx', B: null })).toEqual({
      A: { href: 'data:image/png;base64,xx', pxW: 1, pxH: 2 }
    })
  })
  it('inlines a face view under its own key, and drops just the face when it has none', () => {
    const face = { href: 'parts-image://img/A.face', pxW: 2, pxH: 1, side: 'wire' as const }
    const images = { A: { href: 'parts-image://img/A', pxW: 1, pxH: 1, face } }
    expect(withDataUris(images, { A: 'data:a', 'A.face': 'data:f' })).toEqual({
      A: { href: 'data:a', pxW: 1, pxH: 1, face: { ...face, href: 'data:f' } }
    })
    expect(withDataUris(images, { A: 'data:a', 'A.face': null })).toEqual({
      A: { href: 'data:a', pxW: 1, pxH: 1 }
    })
  })
})

describe('skippedPictureLine — the >5 MB export warning (I3)', () => {
  it('says nothing when every picture made it into the PDF', () => {
    expect(skippedPictureLine([])).toBeUndefined()
  })

  it('names the parts whose picture was dropped, with a count', () => {
    expect(skippedPictureLine(['39-01-3045'])).toBe(
      '⚠ 1 picture(s) skipped (over 5 MB or unreadable): 39-01-3045'
    )
    expect(skippedPictureLine(['A', 'B'])).toBe(
      '⚠ 2 picture(s) skipped (over 5 MB or unreadable): A, B'
    )
  })

  it('composes onto the export alert as a trailing line', () => {
    const alert = ['Exported:', '/tmp/x.pdf', skippedPictureLine(['A'])].filter(Boolean).join('\n')
    expect(alert).toBe('Exported:\n/tmp/x.pdf\n⚠ 1 picture(s) skipped (over 5 MB or unreadable): A')
    // …and adds no blank line when nothing was skipped.
    expect(['Exported:', '/tmp/x.pdf', skippedPictureLine([])].filter(Boolean).join('\n')).toBe(
      'Exported:\n/tmp/x.pdf'
    )
  })
})

/** What the hook gives a component. */
function fileOps(): ReturnType<typeof useFileOps> {
  let ops: ReturnType<typeof useFileOps> | undefined
  const Probe = (): null => {
    ops = useFileOps()
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return ops!
}

describe('File, New', () => {
  const s = () => useHarnessStore.getState()
  const confirm = vi.fn<(question: string) => boolean>()
  beforeEach(() => {
    confirm.mockReset().mockReturnValue(true)
    vi.stubGlobal('window', { confirm })
    s().setDocument(demoDocument(), '/x/m.harness.json', undefined, { pinSheetOrigin: false })
  })
  afterEach(() => vi.unstubAllGlobals())
  const rename = (to: string): void => s().applyEdit((d) => void (d.connectors[0].designator = to))
  /** File, New and then a type; `meanwhile` happens while the dialog asks for it. */
  const startNew = (meanwhile = (): void => {}): void => {
    const { confirmDiscard, newDoc } = fileOps()
    const agreed = confirmDiscard()
    if (!agreed) return
    meanwhile()
    newDoc('circuit', agreed)
  }

  it('asks nothing about a saved document', () => {
    startNew()
    expect(confirm).not.toHaveBeenCalled()
    expect(s().doc.drawing.type).toBe('circuit')
  })

  it('asks once about unsaved work, and not again when the type is chosen', () => {
    rename('A9')
    startNew()
    expect(confirm.mock.calls).toEqual([['Discard unsaved changes?']])
    expect(s().doc.connectors).toEqual([])
  })

  it('goes no further after a no', () => {
    rename('A9')
    const { doc } = s()
    confirm.mockReturnValue(false)
    startNew(() => expect.unreachable())
    expect(s().doc).toBe(doc)
  })

  it('asks again about an edit that came while the dialog was open, and a no keeps it', () => {
    confirm.mockReturnValue(false)
    startNew(() => rename('A9'))
    expect(confirm.mock.calls).toEqual([['The document has changed in the meantime. Discard unsaved changes?']])
    expect([s().doc.connectors[0].designator, s().dirty, s().past.length, s().filePath]).toEqual(['A9', true, 1, '/x/m.harness.json'])

    confirm.mockReturnValue(true)
    startNew(() => rename('A10'))
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(s().doc.connectors).toEqual([])
  })

  it('has nothing to ask when that edit is saved by then', () => {
    startNew(() => {
      rename('A9')
      s().markSaved('/x/m.harness.json')
    })
    expect(confirm).not.toHaveBeenCalled()
    expect(s().doc.connectors).toEqual([])
  })
})

describe('exportPdf', () => {
  const api = {
    exportPdf: vi.fn((_: { parts: { html: string; widthMm: number; tileA4?: boolean }[]; defaultPath: string }) =>
      Promise.resolve<string | null>('/x/m.pdf')
    ),
    partsImageDataUrl: vi.fn((_: string) => Promise.resolve<string | null>(null)),
    libraryLogoDataUrl: vi.fn(() => Promise.resolve<string | null>(null))
  }
  const alert = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('window', { api, alert })
  })
  afterEach(() => vi.unstubAllGlobals())
  const open = (doc: HarnessDocument): void => useHarnessStore.getState().setDocument(doc, '/x/m.harness.json')

  const images = { 'EX-LAMP': { href: 'parts-image://img/EX-LAMP', pxW: 4, pxH: 3 } }
  const roll = { paper: 'Plotter297', orientation: 'landscape', lengthMm: 1000 } as const

  it('prints a PLC schematic with the symbols of the catalog, untiled and with no pictures', async () => {
    const { doc, catalog } = generatedFixture()
    doc.drawing.sheet = { ...roll }
    doc.placements = [{ refId: 'conn-H1', pos: { x: 100, y: 100 } }]
    open(doc)
    await fileOps().exportPdf(images, { tileA4: true, catalog })

    const [{ parts, defaultPath }] = api.exportPdf.mock.calls[0]
    expect(parts.map((p) => p.widthMm)).toEqual([420, 297])
    expect(parts[0].html.split('class="page"')).toHaveLength(5)
    expect(defaultPath).toBe('m-drawing-set.pdf')
    for (const p of parts) expect(p).not.toHaveProperty('tileA4')
    expect(api.partsImageDataUrl).not.toHaveBeenCalled()
    expect(alert.mock.calls).toEqual([['Exported:\n/x/m.pdf']])

    // As a formboard, the same document shows the picture.
    open({ ...doc, drawing: { ...doc.drawing, type: 'formboard' } })
    await fileOps().exportPdf(images)
    expect(api.partsImageDataUrl.mock.calls).toEqual([['EX-LAMP']])
  })

  it('refuses a schematic with nothing to draw before the save dialog', async () => {
    const { doc, catalog } = circuitFixture()
    open(doc)
    await fileOps().exportPdf({}, { catalog })
    expect(api.exportPdf).not.toHaveBeenCalled()
    expect(alert.mock.calls).toEqual([[`PDF export failed:\n${circuitEmptyReason(doc)}`]])
  })

  it('still tiles a formboard on the 297 mm roll', async () => {
    const doc = demoDocument()
    doc.drawing.sheet = { ...roll }
    open(doc)
    await fileOps().exportPdf({}, { tileA4: true })
    const [{ parts, defaultPath }] = api.exportPdf.mock.calls[0]
    expect(parts.map((p) => p.tileA4)).toEqual([true, undefined])
    expect(defaultPath).toBe('m-drawing-set-A4.pdf')
  })
})
