import type { SheetConfig } from '@shared/model/schema'
import { a4Tiles } from '@shared/print/a4Tiles'
import { sheetMm } from '@shared/print/sheet'
import { sheetDescription } from './panel/sheetEdit'

/** What the caller reports back about the export the document's sheet produces. */
export interface ExportSummary {
  /** Total pages across every part. */
  pages: number
  /** One-line plan warning (blocks overlapping, over a wire, outside the sheet, …), if any. */
  warning?: string
  /** Informational note — currently "n bodies have no picture". Never printed. */
  info?: string
}

/**
 * Confirmation for the one PDF export. There is a single export kind — the
 * drawing set is the one 1:1 drawing page plus the A4 document pages — and the
 * drawing page is ALWAYS the document's own sheet (`drawing.sheet`): the
 * formboard shows that sheet fixed in place, so printing on any other paper
 * would cut off something different from what the user laid out against. The
 * sheet is therefore shown read-only here and changed in Document Properties.
 *
 * The one exception is the 297 mm roll, which an office printer can still take:
 * "Tile on A4" cuts the same 1:1 drawing into A4 strips to tape together
 * (`a4Tiles`). The drawing is unchanged; only the paper it comes out on is.
 *
 * The warning line is there so a table sitting on a wire, or anything outside
 * the sheet, is seen BEFORE printing rather than after.
 */
export function ExportDialog({
  sheet,
  summary,
  tileA4,
  onTileA4Change,
  onExport,
  onClose
}: {
  /** The document's drawing sheet — what the drawing page prints at. */
  sheet: SheetConfig
  /** Page breakdown + warnings for that sheet. */
  summary: ExportSummary
  /** "Tile on A4" ticked — acted on only for a `Plotter297` sheet. */
  tileA4: boolean
  onTileA4Change: (tileA4: boolean) => void
  onExport: () => void
  onClose: () => void
}): React.JSX.Element {
  const docPages = summary.pages - 1
  const tiles = sheet.paper === 'Plotter297' ? a4Tiles(sheetMm(sheet)) : null
  const tiled = tiles !== null && tileA4
  const tileSide = sheet.orientation === 'landscape' ? 'portrait' : 'landscape'
  const docLine = `${docPages} A4 document page${docPages === 1 ? '' : 's'}`

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="Export PDF" onClick={(e) => e.stopPropagation()}>
        <h3>Export drawing set (PDF)</h3>
        <div className="modal__row" data-testid="export-sheet">
          {`Drawing: ${sheetDescription(sheet)} — change in Document Properties`}
        </div>
        {tiles && (
          <label className="modal__row" data-testid="export-tile-a4">
            <input type="checkbox" checked={tileA4} onChange={(e) => onTileA4Change(e.target.checked)} />{' '}
            {`Tile on A4 — the drawing at 1:1 on ${tiles.length} A4 ${tileSide} sheets, with cut marks to tape together`}
          </label>
        )}
        <div className="modal__row modal__hint">
          {tiled
            ? `${tiles.length} A4 drawing sheets + ${docLine} = ${tiles.length + docPages} pages — print at actual size (100 %)`
            : `1 drawing sheet + ${docLine} = ${summary.pages} pages`}
        </div>
        {summary.warning && <div className="modal__row modal__warn">{summary.warning}</div>}
        {summary.info && <div className="modal__row modal__info">{summary.info}</div>}
        <div className="modal__actions">
          <button className="panel__add" onClick={onClose}>
            Cancel
          </button>
          <button className="panel__add panel__add--primary" onClick={onExport}>
            Export…
          </button>
        </div>
      </div>
    </div>
  )
}
