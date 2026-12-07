import { readFile, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import { parseDocumentWithNotes } from '../shared/model/serialize'
import { reconcileDocument } from '../shared/model/reconcile'
import { buildDrawingSet } from '../shared/print/drawingSet'
import { pageSetToHtml } from '../shared/print/html'
import { sheetMm } from '../shared/print/sheet'
import type { PartImage } from '../shared/print/picture'
import { partImagesFor } from '../shared/parts/faceView'
import { imageHref } from '../shared/parts/images'
import type { LibraryFaceView } from '../shared/parts/librarySchema'
import {
  bodyPartNumbers,
  drawingSetFileName,
  exportBase,
  pdfTitle,
  skippedPictureLine,
  usedPictureParts,
  withDataUris
} from '../shared/print/exportSet'
import { LIBRARY_SUBDIRS } from './settings'
import { listParts } from './partsLibrary'
import { imageDataUrl, listImages } from './partsImages'
import { logoDataUrl } from './branding'
import { renderExportToPdf } from './pdf'

import { type HeadlessExportRequest } from './headlessExportArgs'

export { EXPORT_FLAG, headlessExportRequest, type HeadlessExportRequest } from './headlessExportArgs'

export interface HeadlessExportResult {
  ok: true
  file: string
  pages: number
  warnings: string[]
}

/**
 * Export one file. `settingsLibrary` is the app's configured library, used when
 * the request names none. Throws on an unreadable or non-harness input; a
 * missing library only means no pictures and no logo, as in the app.
 */
export async function runHeadlessExport(
  req: HeadlessExportRequest,
  settingsLibrary: string | undefined
): Promise<HeadlessExportResult> {
  const input = resolve(req.input)
  const { doc: onDisk } = parseDocumentWithNotes(await readFile(input, 'utf8'))
  // Reconcile exactly as File ▸ Open does, so the PDF shows what the app would.
  const { doc } = reconcileDocument(onDisk)

  const tileA4 = req.tileA4 && doc.drawing.sheet.paper === 'Plotter297'
  const warnings: string[] = []
  if (req.tileA4 && !tileA4) warnings.push('--tile-a4 applies to the 297 mm roll only; exported untiled')

  const libDir = req.library === undefined ? settingsLibrary : req.library || undefined
  let images = {}
  let logo: string | null = null
  if (libDir) {
    const imageDir = join(libDir, LIBRARY_SUBDIRS.images)
    const listing = await listParts(libDir)
    const used = bodyPartNumbers(doc)
    const faceViews: Record<string, LibraryFaceView> = {}
    const photoWidths: Record<string, number> = {}
    for (const part of listing.parts) {
      if (!used.includes(part.partNumber)) continue
      const fv = part.connector?.faceView
      if (fv) faceViews[part.partNumber] = fv
      const w = part.picture?.widthMm
      if (w !== undefined && w > 0) photoWidths[part.partNumber] = w
    }
    const byStem: Record<string, PartImage> = {}
    for (const [stem, img] of Object.entries(await listImages(imageDir)))
      byStem[stem] = { href: imageHref(stem), pxW: img.pxW, pxH: img.pxH }
    const planned = partImagesFor(used, byStem, faceViews, photoWidths)
    const keys = usedPictureParts(doc, planned)
    const dataUrls = Object.fromEntries(
      await Promise.all(keys.map(async (k) => [k, await imageDataUrl(imageDir, k)] as const))
    )
    const skipped = skippedPictureLine(keys.filter((k) => !dataUrls[k]))
    if (skipped) warnings.push(skipped)
    images = withDataUris(planned, dataUrls)
    logo = await logoDataUrl(libDir)
  } else {
    warnings.push('no parts library: exported without part pictures, face views or logo')
  }

  const set = buildDrawingSet(doc, sheetMm(doc.drawing.sheet), { logoDataUri: logo ?? undefined }, images)
  warnings.push(...set.warnings)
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
