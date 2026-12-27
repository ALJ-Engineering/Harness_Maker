import type { HarnessDocument } from '../model/schema'
import { isCircuit } from '../model/circuitLayout'
import { computeFormboard } from '../model/formboard'
import { accessoryPartNumbers, primaryPartNumber } from '../model/bodyParts'
import { faceImageKey } from '../parts/images'
import type { PartImages } from './picture'

/**
 * The pure halves of a drawing-set PDF export, shared by the app's
 * File ▸ Export (renderer, `fileOps.ts`) and the headless export
 * (main, `headlessExport.ts`, behind `harness export-pdf`), so both print
 * the same pictures under the same title.
 */

/**
 * Re-point every picture at a `data:` URI for the PRINT window. The canvas uses
 * `parts-image://` hrefs, but the hidden `printToPDF` window is a different
 * `BrowserWindow` and Chromium will not fetch a custom scheme from inside the
 * printed document — an unresolvable href prints as a blank frame. A part with
 * no data URL (the file vanished between listing and export) is DROPPED rather
 * than drawn empty, so the planner reserves no block for it.
 *
 * Pure: the IO (reading the files as data URLs) happens in the caller, this only swaps.
 */
export function withDataUris(images: PartImages, dataUrls: Record<string, string | null>): PartImages {
  const out: PartImages = {}
  for (const [pn, img] of Object.entries(images)) {
    const d = dataUrls[pn]
    if (!d) continue
    // A face view is inlined the same way, under its own key; one that could
    // not be read is dropped on its own and the photo still prints.
    const { face, ...photo } = img
    const fd = face ? dataUrls[faceImageKey(pn)] : null
    out[pn] = face && fd ? { ...photo, href: d, face: { ...face, href: fd } } : { ...photo, href: d }
  }
  return out
}

/**
 * The warning line for pictures the export could not inline, or undefined when
 * none were. Spec §5.3 caps `parts:imageDataUrl` at 5 MB and returns null past
 * it (also for a file that vanished or stopped being readable between the
 * listing and the export) — `withDataUris` then DROPS the picture, so without
 * this line the PDF just silently comes out without a photo the canvas showed.
 */
export function skippedPictureLine(skipped: string[]): string | undefined {
  if (skipped.length === 0) return undefined
  return `⚠ ${skipped.length} picture(s) skipped (over 5 MB or unreadable): ${skipped.join(', ')}`
}

/**
 * Image keys that actually name a picture in this document, deduped: each
 * used part number, plus its face-view key (`faceImageKey`) when it has one.
 */
export function usedPictureParts(doc: HarnessDocument, images: PartImages): string[] {
  const used = new Set<string>()
  for (const b of computeFormboard(doc).bodies) {
    const pn = primaryPartNumber(doc, b.id)
    if (pn && images[pn]) {
      used.add(pn)
      if (images[pn].face) used.add(faceImageKey(pn))
      // Accessory photos print in the same block, so they are inlined too.
      for (const a of accessoryPartNumbers(doc, b.id)) if (images[a]) used.add(a)
    }
  }
  return [...used]
}

/**
 * The part numbers whose pictures the board can show: one per connector,
 * terminal and splice, plus each connector's accessories (drawn in its block),
 * deduped, in document order.
 */
export function bodyPartNumbers(doc: HarnessDocument): string[] {
  const out: string[] = []
  for (const b of [...doc.connectors, ...doc.freeTerminals, ...doc.splices]) {
    for (const pn of [primaryPartNumber(doc, b.id), ...accessoryPartNumbers(doc, b.id)])
      if (pn && !out.includes(pn)) out.push(pn)
  }
  return out
}

/** `<title>` for the exported PDF: part number (or title) plus revision. */
export function pdfTitle(doc: HarnessDocument, base: string): string {
  const tb = doc.drawing.titleBlock
  return [tb?.partNumber ?? tb?.title ?? base, tb?.revision].filter(Boolean).join(' ')
}

/** A clean base for export filenames, derived from the document's file path. */
export function exportBase(path: string | null): string {
  if (!path) return 'harness'
  const file = path.split(/[\\/]/).pop() ?? path
  return file.replace(/\.harness\.json$/i, '').replace(/\.[^.]+$/, '') || 'harness'
}

/** Whether "Tile on A4" applies, when it is asked for: only to a formboard on the 297 mm roll. */
export function tilesOnA4(doc: HarnessDocument, asked: boolean): boolean {
  return asked && !isCircuit(doc) && doc.drawing.sheet.paper === 'Plotter297'
}

/** The file name the export offers by default: `<base>-drawing-set[-A4].pdf`. */
export function drawingSetFileName(path: string | null, tileA4 = false): string {
  return `${exportBase(path)}-drawing-set${tileA4 ? '-A4' : ''}.pdf`
}
