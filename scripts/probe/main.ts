/**
 * Headless export of the demo document through the REAL main-process path.
 *
 * This is a measurement instrument, not a feature: it drives
 * `renderExportToPdf` — the same function the `doc:exportPdf` IPC handler uses —
 * so what comes out is byte-for-byte what a user's "Export PDF" produces, minus
 * the save dialog. `scripts/probe-pdf-export.mjs` bundles it, runs it under
 * Electron, and then measures the result with `pdfinfo` + the 100 mm scale bar.
 *
 * Usage (under Electron):  probe.cjs [--] <out.pdf> [paper] [orientation]
 * (the runner always passes `--`; see `probe-pdf-export.mjs` for why)
 * `paper` is A4 (default) | A3 | A2 | A1 | A0 | `Plotter:<lengthMm>` (a
 * 914 mm roll of that length) | `Plotter297:<lengthMm>` (a 297 mm roll) and
 * applies to the 1:1 DRAWING page only — the BOM /
 * Wiring Table / Cutlist pages are always A4 landscape by design
 * (`DOCUMENT_PAGE_SHEET`), which is exactly what the mixed-page-size merge
 * needs to be proven against.
 *
 *   probe.cjs [--] <out.pdf> circuit [full | no-library | no-coil]
 * exports the PLC schematic of the test fixture instead: as Generate lays it
 * out, or the same layout without its library (plain boxes) or without K1's coil
 * (wires that are not drawn).
 */
import { app } from 'electron'
import { writeFile } from 'fs/promises'
import { generatedFixture } from '@shared/circuit/fixture'
import { demoDocument } from '@shared/model/document'
import { buildDrawingSet, type DrawingSetOutput } from '@shared/print/drawingSet'
import { pageSetToHtml } from '@shared/print/html'
import type { PartImages } from '@shared/print/picture'
import { sheetMm } from '@shared/print/sheet'
import { PLOTTER_MAX_LENGTH_MM, type PaperSize, type RollPaper, type SheetConfig } from '@shared/model/schema'
import { renderExportToPdf } from '../../src/main/pdf'

const PAPERS: PaperSize[] = ['A4', 'A3', 'A2', 'A1', 'A0']

/**
 * The picture fixture. A **real, decodable** 2x2 RGB PNG (76 bytes, generated
 * once with zlib + CRC32 and pasted here), not the header-only stub the unit
 * tests use: the point of this probe is that Chromium actually DECODES the
 * image and embeds it in the PDF, which `pdfimages -list` then confirms. A
 * header-only PNG would still produce an `<image>` tag and no embedded image.
 *
 * It is handed to `buildDrawingSet` as a `data:` URI because the print window
 * has no `parts-image://` protocol registered — exactly what the real export
 * does (`fileOps.withDataUris` converts every href before the IPC call).
 */
const FIXTURE_PART = 'PROBE-HSG'
const FIXTURE_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR42mP4zwAEQGIBw///DAAdFASd1dC4YAAAAABJRU5ErkJggg=='
const FIXTURE_IMAGES: PartImages = {
  [FIXTURE_PART]: {
    href: `data:image/png;base64,${FIXTURE_PNG_B64}`,
    pxW: 2,
    pxH: 2
  }
}

const VARIANTS = ['full', 'no-library', 'no-coil']

function circuitSet(variant = 'full'): DrawingSetOutput {
  if (!VARIANTS.includes(variant)) throw new Error(`unknown variant ${variant} (expected one of ${VARIANTS.join(', ')})`)
  const { doc, catalog } = generatedFixture()
  if (variant === 'no-coil') doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
  return buildDrawingSet(doc, sheetMm(doc.drawing.sheet), {}, {}, variant === 'no-library' ? undefined : catalog)
}

/** The demo document with exactly ONE picture block: its first connector gets a part number the fixture library has a photo for. */
function formboardSet(sheet: SheetConfig): DrawingSetOutput {
  const doc = demoDocument()
  // The demo document carries no part numbers of its own.
  doc.connectors[0].housing = { partNumber: FIXTURE_PART }
  // No logo: the probe measures geometry, and a data-URI logo would only add
  // megabytes to the HTML. `PrintBranding.logoDataUri` is optional; without
  // it the logo cell is left empty.
  return buildDrawingSet(doc, sheetMm(sheet), {}, FIXTURE_IMAGES)
}

function parseSheet(paper = 'A4', orientation = 'landscape'): SheetConfig {
  if (orientation !== 'portrait' && orientation !== 'landscape') {
    throw new Error(`unknown orientation ${orientation}`)
  }
  // `Plotter:<lengthMm>` / `Plotter297:<lengthMm>` — deliberately NOT clamped to PLOTTER_MAX_LENGTH_MM, so
  // the probe can measure where Chromium's page size stops being exact; it only
  // warns when the length is past the validated cap.
  const plot = /^(Plotter|Plotter297):(\d+(?:\.\d+)?)$/.exec(paper)
  if (plot) {
    const lengthMm = Number(plot[2])
    if (lengthMm > PLOTTER_MAX_LENGTH_MM) {
      console.warn(`plotter length ${lengthMm} mm is past PLOTTER_MAX_LENGTH_MM (${PLOTTER_MAX_LENGTH_MM})`)
    }
    return { paper: plot[1] as RollPaper, orientation, lengthMm }
  }
  if (!PAPERS.includes(paper as PaperSize)) {
    throw new Error(`unknown paper ${paper} (expected one of ${PAPERS.join(', ')}, Plotter:<lengthMm>, Plotter297:<lengthMm>)`)
  }
  return { paper: paper as PaperSize, orientation }
}

// `renderPartToPdf` closes its hidden BrowserWindow between parts, and with no
// window left Electron's DEFAULT `window-all-closed` handler quits the app —
// killing the export mid-await, silently, with exit code 0. The real app has
// its own handler (src/main/index.ts); the probe needs one too.
app.on('window-all-closed', () => {})

app
  .whenReady()
  .then(async () => {
    const argv = process.argv.slice(2)
    const [out, paper, option] = argv[0] === '--' ? argv.slice(1) : argv
    if (!out) throw new Error('usage: probe.cjs <out.pdf> [paper] [orientation]')
    const set = paper === 'circuit' ? circuitSet(option) : formboardSet(parseSheet(paper, option))
    const title = 'Harness probe'
    const htmls = set.parts.map((p) => pageSetToHtml(p, title))
    const pdf = await renderExportToPdf({
      parts: set.parts.map((p, i) => ({
        html: htmls[i],
        widthMm: p.sheet.wMm,
        heightMm: p.sheet.hMm
      })),
      defaultPath: out,
      title
    })
    await writeFile(out, Buffer.from(pdf))
    // Part 0 (the drawing page) is dumped beside the PDF so the runner can
    // count its `<image>` tags — the cheap half of the picture gate. The
    // expensive half is `pdfimages -list` on the PDF itself, which only passes
    // if Chromium actually decoded and embedded the bytes.
    await writeFile(out.replace(/\.pdf$/, '-part0.html'), htmls[0])
    console.log(
      `wrote ${out}: ${set.type}, drawing sheet ${set.parts[0].sheet.wMm} × ${set.parts[0].sheet.hMm} mm, ` +
        `${set.drawingPages} drawing page${set.drawingPages === 1 ? '' : 's'} + ` +
        `${set.pageCount - set.drawingPages} document pages = ${set.pageCount} pages` +
        [...set.notDrawn.map((w) => `not drawn: ${w}`), ...set.warnings].map((w) => `\n  ${w}`).join('')
    )
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
