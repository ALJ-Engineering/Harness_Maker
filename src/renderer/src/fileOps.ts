import { useCallback } from 'react'
import { useHarnessStore, type LoadInfo } from './store'
import { serializeDocument, parseDocumentWithNotes } from '@shared/model/serialize'
import { reconcileDocument } from '@shared/model/reconcile'
import { reportToHtml } from '@shared/export/html'
import { computeBom, computeCutList, bomToCsv, cutListToCsv } from '@shared/export/bom'
import { buildDrawingSet, type DrawingSetOutput } from '@shared/print/drawingSet'
import { pageSetToHtml } from '@shared/print/html'
import { sheetMm } from '@shared/print/sheet'
import { isCircuit } from '@shared/model/circuitLayout'
import type { CircuitDrawing } from '@shared/circuit/layout'
import type { CircuitCatalog } from '@shared/circuit/units'
import type { PartImages } from '@shared/print/picture'
import {
  drawingSetFileName,
  exportBase,
  pdfTitle,
  skippedPictureLine,
  tilesOnA4,
  usedPictureParts,
  withDataUris
} from '@shared/print/exportSet'
import type { DrawingType, HarnessDocument } from '@shared/model/schema'
import type { PrintBranding } from '@shared/print/titleBlock'

const DEFAULT_NAME = 'untitled.harness.json'

// The pure export helpers live in `@shared/print/exportSet` (the headless
// `harness export-pdf` uses them too); re-exported for existing importers.
export { skippedPictureLine, usedPictureParts, withDataUris }

/**
 * Build the whole drawing set for a PDF export — pure, no IO. The result is
 * several page sets of DIFFERENT paper sizes (the 1:1 drawing page at the
 * document's own `drawing.sheet`, the fixed sheet the formboard shows — there
 * is no per-export paper choice — or the A3 sheets of a PLC schematic; document
 * pages at A4 landscape); each becomes
 * one part of the IPC payload,
 * and main merges the rendered parts into one file. Also used by the export
 * dialog to show the page breakdown and the plan warnings before printing.
 *
 * `images` is the part-photo library keyed by part number; empty ⇒ no picture
 * blocks. The export path passes `data:` hrefs (see `withDataUris`), the dialog
 * passes the canvas' `parts-image://` ones — neither is fetched while planning,
 * only `pxW`/`pxH` are, so the page breakdown is the same either way.
 *
 * `branding` carries the title-block logo, read from the parts library
 * (`<library>/branding/logo.*`); empty ⇒ an empty logo cell. The app has no
 * logo of its own.
 *
 * `catalog` is the parts library a PLC schematic takes its symbols from; without
 * it every device is a plain box. Give one whose layout was already computed with
 * that layout.
 */
export function buildExport(
  given: HarnessDocument | CircuitDrawing,
  images: PartImages = {},
  branding: PrintBranding = {},
  catalog?: CircuitCatalog
): DrawingSetOutput {
  const { drawing } = 'connectors' in given ? given : given.doc
  return buildDrawingSet(given, sheetMm(drawing.sheet), branding, images, catalog)
}

/**
 * Parse file text into the document the store should hold: parse, then repair
 * the unambiguous danglers an older file may carry (documents written before
 * the session-11 fixes can hold labels/cables/spans pointing at entities their
 * delete paths failed to prune). When something WAS repaired, the unrepaired
 * document rides along as `onDiskDoc` so the store can mark the load dirty —
 * saving would rewrite the file, and the title's • says so.
 *
 * The loader's own migration notes (legacy `sheets[]`, free-form `titleBlock`,
 * an invalid `drawing.sheet`) ride along as `migrated` and are shown next to
 * the repairs.
 * Throws `DocumentParseError` for a file that isn't a harness document.
 */
export function loadFromText(content: string): { doc: HarnessDocument; load: LoadInfo } {
  const { doc: onDisk, migrated } = parseDocumentWithNotes(content)
  const { doc, repairs } = reconcileDocument(onDisk)
  return {
    doc,
    load: repairs.length > 0 ? { repairs, migrated, onDiskDoc: onDisk } : { repairs, migrated }
  }
}

/**
 * Put a file just opened or saved at the top of File ▸ Open Recent. Never
 * blocks or fails the open/save it follows: a settings write that fails only
 * leaves the list as it was.
 */
function noteRecent(path: string): void {
  void window.api.addRecentFile(path).catch(() => {})
}

/** `useFileOps().confirmDiscard`. */
function confirmDiscard(agreed?: HarnessDocument): HarnessDocument | null {
  const { doc, dirty } = useHarnessStore.getState()
  const question = `${agreed ? 'The document has changed in the meantime. ' : ''}Discard unsaved changes?`
  return doc === agreed || !dirty || window.confirm(question) ? doc : null
}

/**
 * Make a file that main has read the open document, in place of `agreed` (from
 * `confirmDiscard`), and note it as recent. Reading takes time, so an edit that
 * came after that answer is asked about first; a no keeps the document. A file
 * that is not a harness document is reported and changes nothing.
 */
function loadOpened(res: { path: string; content: string }, agreed?: HarnessDocument): void {
  try {
    // Reconcile BEFORE the document becomes store state; the repairs then
    // surface as `repaired-on-load` notices in the DRC panel.
    const { doc, load } = loadFromText(res.content)
    if (!confirmDiscard(agreed)) return
    useHarnessStore.getState().setDocument(doc, res.path, load)
  } catch (e) {
    window.alert(`Could not open file:\n${(e as Error).message}`)
    return
  }
  noteRecent(res.path)
}

/** Basename of a path, for titles/dialogs. */
export function baseName(path: string | null): string {
  if (!path) return 'Untitled'
  return path.split(/[\\/]/).pop() ?? path
}

export interface ExportOptions {
  tileA4?: boolean
  /** Where a PLC schematic takes its symbols from. */
  catalog?: CircuitCatalog
}

/**
 * File operations that bridge the store to the main process via window.api.
 * Reads live state with getState() so callbacks never close over stale values.
 */
export function useFileOps(): {
  open: () => Promise<void>
  openRecent: (path: string) => Promise<void>
  openStartup: () => Promise<void>
  save: () => Promise<void>
  saveAs: () => Promise<void>
  /**
   * Asks about unsaved changes. The document that may go, or null when it must
   * stay. Nothing is asked about `agreed`: a document that may go already.
   */
  confirmDiscard: (agreed?: HarnessDocument) => HarnessDocument | null
  /**
   * An empty document in place of `agreed` (from `confirmDiscard`). An edit that
   * came after that answer, from an agent for example, is asked about first; a no
   * keeps the document.
   */
  newDoc: (type: DrawingType, agreed: HarnessDocument) => void
  exportPdf: (images?: PartImages, opts?: ExportOptions) => Promise<void>
  exportBom: () => Promise<void>
} {
  const saveAs = useCallback(async () => {
    const { doc, filePath, markSaved } = useHarnessStore.getState()
    const path = await window.api.saveDocumentAs(
      serializeDocument(doc),
      filePath ?? DEFAULT_NAME
    )
    // `doc`, not the store's current one: an agent edit during the await is not on disk.
    if (path) {
      markSaved(path, doc)
      noteRecent(path)
    }
  }, [])

  const save = useCallback(async () => {
    const { doc, filePath, markSaved } = useHarnessStore.getState()
    if (!filePath) return saveAs()
    const written = await window.api.saveDocument(filePath, serializeDocument(doc))
    markSaved(written, doc)
    noteRecent(written)
  }, [saveAs])

  const open = useCallback(async () => {
    const agreed = confirmDiscard()
    if (!agreed) return
    const res = await window.api.openDocument()
    if (res) loadOpened(res, agreed)
  }, [])

  // File ▸ Open Recent ▸ <path>: Open without the dialog.
  const openRecent = useCallback(async (path: string) => {
    const agreed = confirmDiscard()
    if (!agreed) return
    const res = await window.api.openRecentDocument(path)
    if ('error' in res) window.alert(`Could not open file:\n${res.error}`)
    else loadOpened(res, agreed)
  }, [])

  // The file named on the command line, loaded when the window comes up. Nobody
  // has agreed to anything by then, so any unsaved work is asked about: an agent
  // can edit the start document while the file is read.
  const openStartup = useCallback(async () => {
    const res = await window.api.openStartupDocument()
    if (!res) return
    if ('error' in res) window.alert(`Could not open file:\n${res.error}`)
    else loadOpened(res)
  }, [])

  // File ▸ New: `confirmDiscard`, then the shell asks for the type (`NewDialog`), then this.
  const newDoc = useCallback((type: DrawingType, agreed: HarnessDocument) => {
    if (confirmDiscard(agreed)) useHarnessStore.getState().newDocument(type)
  }, [])

  const exportPdf = useCallback(async (images: PartImages = {}, opts: ExportOptions = {}) => {
    const { doc, filePath } = useHarnessStore.getState()
    const base = exportBase(filePath)
    // "Tile on A4" is offered for the 297 mm roll only; main cuts the drawing part.
    const tileA4 = tilesOnA4(doc, !!opts.tileA4)
    // Pagination happens inside the try as well: a builder throwing on an odd
    // document must surface as the same alert, not an unhandled rejection.
    try {
      // Only the parts this document actually shows are read back as data URIs;
      // a shared library can hold hundreds of photos. A PLC schematic shows none.
      const pictured = isCircuit(doc) ? [] : usedPictureParts(doc, images)
      const dataUrls = Object.fromEntries(
        await Promise.all(
          pictured.map(
            async (pn) => [pn, await window.api.partsImageDataUrl(pn)] as const
          )
        )
      )
      const skipped = Object.entries(dataUrls)
        .filter(([, url]) => !url)
        .map(([pn]) => pn)
      const logo = await window.api.libraryLogoDataUrl()
      const out = buildExport(doc, withDataUris(images, dataUrls), { logoDataUri: logo ?? undefined }, opts.catalog)
      if (out.empty !== null) throw new Error(out.empty)
      const title = pdfTitle(doc, base)
      const written = await window.api.exportPdf({
        // Part 0 is the drawing (`DrawingSetOutput.parts`).
        parts: out.parts.map((p, i) => ({
          html: pageSetToHtml(p, title),
          widthMm: p.sheet.wMm,
          heightMm: p.sheet.hMm,
          ...(tileA4 && i === 0 ? { tileA4: true } : {})
        })),
        defaultPath: drawingSetFileName(filePath, tileA4),
        title: 'Export drawing set (PDF)'
      })
      // The export dialog's summary is built synchronously from the plan and
      // cannot know a file's size, so the skipped-picture warning rides on the
      // post-export alert instead.
      if (written)
        window.alert(['Exported:', written, skippedPictureLine(skipped)].filter(Boolean).join('\n'))
    } catch (e) {
      window.alert(`PDF export failed:\n${(e as Error).message}`)
    }
  }, [])

  const exportBom = useCallback(async () => {
    const { doc, filePath } = useHarnessStore.getState()
    const base = exportBase(filePath)
    const written = await window.api.exportFiles(
      [
        { suffix: '.html', content: reportToHtml(doc) },
        { suffix: '-bom.csv', content: bomToCsv(computeBom(doc)) },
        { suffix: '-cutlist.csv', content: cutListToCsv(computeCutList(doc)) }
      ],
      `${base}.html`,
      'Export BOM & cut list'
    )
    if (written) window.alert(`Exported:\n${written.join('\n')}`)
  }, [])

  return { open, openRecent, openStartup, save, saveAs, confirmDiscard, newDoc, exportPdf, exportBom }
}
