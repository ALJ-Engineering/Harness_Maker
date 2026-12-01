import { describe, it, expect } from 'vitest'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, rgb } from 'pdf-lib'
import { tileOnA4 } from './pdfTile'

const PT_PER_MM = 72 / 25.4

/** A one-page drawing of `wMm` × `hMm` whose content stream is padded with `boxes` rectangles. */
async function drawing(wMm: number, hMm: number, title?: string, boxes = 10): Promise<Uint8Array> {
  const d = await PDFDocument.create()
  if (title) d.setTitle(title)
  const page = d.addPage([wMm * PT_PER_MM, hMm * PT_PER_MM])
  for (let i = 0; i < boxes; i++)
    page.drawRectangle({ x: (i % 400) * 10, y: 30 + (i % 50) * 10, width: 5, height: 5, color: rgb(0, 0, 0) })
  return d.save()
}

/** The page's content operators as text. */
function contentText(doc: PDFDocument, pageIndex: number): string {
  const contents = doc.getPages()[pageIndex].node.Contents()!
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents]
  return streams
    .map((s) => new TextDecoder('latin1').decode(decodePDFRawStream(s as PDFRawStream).decode()))
    .join('\n')
}

describe('tileOnA4', () => {
  it('cuts a 1500 × 297 mm drawing onto 8 A4 portrait sheets and keeps the title', async () => {
    const out = await PDFDocument.load(await tileOnA4(await drawing(1500, 297, 'X1 rev A')))
    expect(out.getPageCount()).toBe(8)
    for (const p of out.getPages()) {
      expect(p.getWidth() / PT_PER_MM).toBeCloseTo(210, 6)
      expect(p.getHeight() / PT_PER_MM).toBeCloseTo(297, 6)
    }
    expect(out.getTitle()).toBe('X1 rev A')
  })

  it('clips each sheet to its strip and shifts the drawing under it', async () => {
    const out = await PDFDocument.load(await tileOnA4(await drawing(1500, 297)))
    const ops = contentText(out, 2) // sheet 3: drawing x 380 → 570 mm
    const num = (mm: number): string => String(mm * PT_PER_MM).slice(0, 8)
    // Clip: x = 10 mm, width = 190 mm, full height.
    expect(ops).toMatch(new RegExp(`${num(10)}\\d* 0 ${num(190)}\\d* ${num(297)}\\d* re\\s+W\\s+n`))
    // The page drawn at x = 10 − 380 = −370 mm.
    expect(ops).toContain(`1 0 0 1 -${num(370)}`)
  })

  it('embeds the drawing once for all sheets, so the file does not grow per sheet', async () => {
    const src = await drawing(1500, 297, undefined, 40000)
    const tiled = await tileOnA4(src)
    const out = await PDFDocument.load(tiled)
    const xobjectRefs = out.getPages().map((p) => {
      const xo = p.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict)
      return xo.values().map(String)
    })
    expect(new Set(xobjectRefs.flat()).size).toBe(1)
    // About the drawing's own size: no copy per sheet, and no leftover second copy of the content.
    expect(tiled.length).toBeLessThan(src.length * 1.3)
  })

  it('passes a page that is not a 297 mm roll through unchanged', async () => {
    const out = await PDFDocument.load(await tileOnA4(await drawing(2000, 914)))
    expect(out.getPageCount()).toBe(1)
    expect(out.getPage(0).getWidth() / PT_PER_MM).toBeCloseTo(2000, 6)
  })

  it('labels with a title Helvetica cannot draw, instead of throwing', async () => {
    const out = await PDFDocument.load(await tileOnA4(await drawing(400, 297, 'X1 → X2 ✓ Ström')))
    expect(out.getPageCount()).toBe(3)
  })
})
