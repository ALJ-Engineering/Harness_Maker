import { readFile, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import { parseDocumentWithNotes } from '../shared/model/serialize'
import { reconcileDocument } from '../shared/model/reconcile'
import { isCircuit } from '../shared/model/circuitLayout'
import { LibraryCatalog } from '../shared/parts/catalog'
import { buildDrawingSet, missingSymbolsLine } from '../shared/print/drawingSet'
import { circuitEmptyReason } from '../shared/circuit/layout'
import { drawingFindings } from '../shared/print/drawingFindings'
import { pageSetToHtml } from '../shared/print/html'
import type { PartImages } from '../shared/print/picture'
import { sheetMm } from '../shared/print/sheet'
import {
  drawingSetFileName,
  exportBase,
  pdfTitle,
  skippedPictureLine,
  tilesOnA4,
  usedPictureParts,
  withDataUris
} from '../shared/print/exportSet'
import { cannotOpenLibrary, listingError } from '../cli/libraryContext'
import { LIBRARY_SUBDIRS } from './settings'
import { libraryPictures } from './libraryPictures'
import { imageDataUrl } from './partsImages'
import { listParts } from './partsLibrary'
import { logoDataUrl } from './branding'
import { renderExportToPdf } from './pdf'

import { type HeadlessExportRequest } from './headlessExportArgs'

export { EXPORT_FLAG, headlessExportRequest, type HeadlessExportRequest } from './headlessExportArgs'

export interface HeadlessExportResult {
  ok: true
  file: string
  pages: number
  /** Readable lines: what the export had to leave out, then the findings about the drawing that `check` lists. */
  warnings: string[]
}

/**
 * Export one file. `settingsLibrary` is the app's configured library, used when
 * the request names none. Throws on an unreadable or non-harness input, and on a
 * PLC schematic with nothing to draw or symbols that cannot be read; a missing library only means no pictures
 * (or plain boxes for the symbols) and no logo, as in the app.
 */
export async function runHeadlessExport(
  req: HeadlessExportRequest,
  settingsLibrary: string | undefined
): Promise<HeadlessExportResult> {
  const input = resolve(req.input)
  const { doc: onDisk } = parseDocumentWithNotes(await readFile(input, 'utf8'))
  // Reconcile exactly as File ▸ Open does, so the PDF shows what the app would.
  const { doc } = reconcileDocument(onDisk)

  const circuit = isCircuit(doc)
  const tileA4 = tilesOnA4(doc, req.tileA4)
  const warnings: string[] = []
  if (req.tileA4 && !tileA4)
    warnings.push(
      circuit
        ? '--tile-a4 does not apply to a PLC schematic; exported untiled'
        : '--tile-a4 applies to the 297 mm roll only; exported untiled'
    )

  const libDir = req.library === undefined ? settingsLibrary : req.library || undefined
  let images: PartImages = {}
  let catalog: LibraryCatalog | undefined
  const logo = libDir ? await logoDataUrl(libDir) : null
  if (libDir && circuit) {
    // A schematic shows no part pictures, but takes its symbols from the records.
    const { parts, errors } = await listParts(libDir)
    const unlisted = listingError(errors)
    if (unlisted !== undefined) throw new Error(cannotOpenLibrary(libDir, unlisted))
    catalog = new LibraryCatalog(parts)
    // Without these an unreadable record would only be reported as a missing one.
    warnings.push(...errors.map(({ file, error }) => `parts library: cannot read ${file}: ${error}`))
  } else if (libDir) {
    const imageDir = join(libDir, LIBRARY_SUBDIRS.images)
    const planned = await libraryPictures(libDir, doc)
    const keys = usedPictureParts(doc, planned)
    const dataUrls = Object.fromEntries(
      await Promise.all(keys.map(async (k) => [k, await imageDataUrl(imageDir, k)] as const))
    )
    const skipped = skippedPictureLine(keys.filter((k) => !dataUrls[k]))
    if (skipped) warnings.push(skipped)
    images = withDataUris(planned, dataUrls)
  } else {
    warnings.push(
      circuit
        ? 'no parts library: exported with plain boxes and no logo'
        : 'no parts library: exported without part pictures, face views or logo'
    )
  }

  const set = buildDrawingSet(doc, sheetMm(doc.drawing.sheet), { logoDataUri: logo ?? undefined }, images, catalog)
  if (set.empty !== null) throw new Error(circuitEmptyReason(doc, 'command') ?? set.empty)
  warnings.push(...drawingFindings(doc, { images, circuit: set.circuit }).map((f) => f.message))
  const noSymbol = missingSymbolsLine(set.missingSymbols)
  if (noSymbol) warnings.push(noSymbol)
  const title = pdfTitle(doc, exportBase(input))
  const output = resolve(req.output ?? join(dirname(input), drawingSetFileName(input, tileA4)))
  const pdf = await renderExportToPdf({
    parts: set.parts.map((p, i) => ({
      html: pageSetToHtml(p, title),
      widthMm: p.sheet.wMm,
      heightMm: p.sheet.hMm,
      ...(tileA4 && i === 0 ? { tileA4: true } : {})
    })),
    defaultPath: output,
    title
  })
  await writeFile(output, pdf)
  return { ok: true, file: output, pages: set.pageCount, warnings }
}
