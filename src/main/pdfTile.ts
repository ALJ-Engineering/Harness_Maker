/**
 * Tile the rendered drawing page onto A4 sheets at 1:1 (`a4Tiles` — the
 * "Tile on A4" export of a 297 mm plotter-roll drawing). Pure `pdf-lib`, no
 * Electron import, so it is unit-testable in the node test env, like
 * `pdfMerge.ts`.
 *
 * Each source page is embedded ONCE as a form XObject and every sheet draws it
 * through a clip of its strip. Embedding a cropped copy per sheet instead
 * repeats the whole page — part photos included — on every sheet: a 650 kB
 * drawing became 5 MB over eight sheets. Vector stays vector either way, and
 * the tiled file is about the size of the drawing it came from.
 *
 * A page that is not a 297 mm roll is copied through unchanged; the `/Title`
 * is handed over by hand, as in `mergePdfs`.
 */
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRef,
  StandardFonts,
  clip,
  degrees,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb
} from 'pdf-lib'
import { a4Tiles } from '../shared/print/a4Tiles'

const PT_PER_MM = 72 / 25.4
const LABEL_PT = 7

/** Helvetica is WinAnsi-encoded: pdf-lib throws on anything else, so a title like `X1 → X2` is made safe first. */
const winAnsiSafe = (s: string): string => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')

export async function tileOnA4(bytes: Uint8Array): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes)
  const out = await PDFDocument.create()
  const title = src.getTitle()
  if (title) out.setTitle(title)
  const font = await out.embedFont(StandardFonts.Helvetica)

  for (const [i, page] of src.getPages().entries()) {
    const { width, height } = page.getSize()
    const drawing = { wMm: width / PT_PER_MM, hMm: height / PT_PER_MM }
    const tiles = a4Tiles(drawing, winAnsiSafe(title ?? '').trim())
    if (!tiles) {
      const [copy] = await out.copyPages(src, [i])
      out.addPage(copy)
      continue
    }
    // Bring the page over ONCE and embed it. The form XObject gets its own
    // re-encoded copy of the content, so the copied page and its content stream
    // are then dropped — left in the context, `save` would write the drawing twice.
    const [copied] = await out.copyPages(src, [i])
    const whole = await out.embedPage(copied)
    await whole.embed()
    const contents = copied.node.get(PDFName.of('Contents'))
    for (const ref of contents instanceof PDFArray ? contents.asArray() : [contents])
      if (ref instanceof PDFRef) out.context.delete(ref)
    out.context.delete(copied.ref)

    for (const t of tiles) {
      const sheet = out.addPage([t.sheet.wMm * PT_PER_MM, t.sheet.hMm * PT_PER_MM])
      // Top-left mm → PDF points (origin bottom-left, y up).
      const X = (xMm: number): number => xMm * PT_PER_MM
      const Y = (yMm: number): number => (t.sheet.hMm - yMm) * PT_PER_MM

      // Clip to the strip, then draw the whole page shifted so the strip's
      // top-left lands on `at`.
      sheet.pushOperators(
        pushGraphicsState(),
        rectangle(X(t.at.x), Y(t.at.y + t.src.h), t.src.w * PT_PER_MM, t.src.h * PT_PER_MM),
        clip(),
        endPath()
      )
      sheet.drawPage(whole, { x: X(t.at.x - t.src.x), y: Y(t.at.y - t.src.y + drawing.hMm) })
      sheet.pushOperators(popGraphicsState())

      for (const m of t.cutMarks)
        sheet.drawLine({
          start: { x: X(m.x1), y: Y(m.y1) },
          end: { x: X(m.x2), y: Y(m.y2) },
          thickness: 0.4,
          color: rgb(0, 0, 0)
        })
      for (const l of t.labels) {
        const half = font.widthOfTextAtSize(l.text, LABEL_PT) / 2
        const at = l.vertical ? { x: X(l.x), y: Y(l.y) - half } : { x: X(l.x) - half, y: Y(l.y) }
        sheet.drawText(l.text, {
          ...at,
          size: LABEL_PT,
          font,
          color: rgb(0.35, 0.35, 0.35),
          ...(l.vertical ? { rotate: degrees(90) } : {})
        })
      }
    }
  }
  return out.save({ useObjectStreams: false })
}
