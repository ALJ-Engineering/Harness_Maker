import type { Rect, SheetMm } from './sheet'

/**
 * Printing a 297 mm plotter-roll drawing (`Plotter297`) on an office printer:
 * the drawing is cut ACROSS the roll into strips, each printed 1:1 on its own
 * A4 sheet and taped back together. The roll's 297 mm width is A4's long side,
 * so a sheet carries the drawing's whole width and `A4_TILE_STRIP_MM` of its
 * length — A4 portrait for a landscape roll, A4 landscape for a portrait one.
 *
 * The strip sits between `A4_TILE_MARGIN_MM` blank margins, so the printer's
 * unprintable edge (3–5 mm) never eats drawing; across the roll the drawing's
 * own blank border (`PAGE_MARGIN`) takes it. Strips abut exactly: trim the
 * leading margin of sheets 2..n on the cut marks and lay each over the previous
 * sheet's trailing margin, edge on its marks.
 *
 * Pure geometry, top-left origin, mm — `main/pdfTile.ts` draws it with pdf-lib.
 */
export const A4_TILE_MARGIN_MM = 10
/** Drawing per sheet, along the roll: A4's short side less both margins. */
export const A4_TILE_STRIP_MM = 210 - 2 * A4_TILE_MARGIN_MM

const ROLL_WIDTH_MM = 297
/** Chromium's page box comes back a hair off (297.01 mm); anything this close is the roll. */
const ROLL_TOL_MM = 1
/** Cut marks run in the band between the paper edge and the drawing's frame. */
const MARK_FROM_MM = 1
const MARK_TO_MM = 8.5
/** A label's baseline, this far into the margin from the strip edge (glyphs sit ~1.8 mm on the margin side of it). */
const LABEL_INSET_MM = 2.6

/** A straight line on the sheet, mm. */
export interface TileLine {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * A margin label: (`x`, `y`) is the middle of its baseline, sheet mm. A
 * `vertical` label is turned 90° anticlockwise (reads bottom-to-top) and its
 * glyphs lie on the smaller-x side of the baseline; a horizontal one reads
 * left-to-right with its glyphs above the baseline.
 */
export interface TileLabel {
  text: string
  x: number
  y: number
  vertical: boolean
}

export interface A4Tile {
  /** The A4 sheet. */
  sheet: SheetMm
  /** The part of the drawing this sheet carries, drawing mm. */
  src: Rect
  /** Where `src`'s top-left corner lands on the sheet. */
  at: { x: number; y: number }
  /** Short marks at both cut edges of the strip, in the bands beyond the drawing. */
  cutMarks: TileLine[]
  labels: TileLabel[]
}

/**
 * The A4 sheets a drawing of size `drawing` prints on, in assembly order — or
 * `null` when neither side is the 297 mm roll width. `title` heads the
 * sheet-number label (omitted when empty).
 */
export function a4Tiles(drawing: SheetMm, title = ''): A4Tile[] | null {
  const isRoll = (mm: number): boolean => Math.abs(mm - ROLL_WIDTH_MM) <= ROLL_TOL_MM
  // Landscape: the roll runs left → right and the strips are columns.
  // Portrait: it runs top → bottom and the strips are rows.
  const across = isRoll(drawing.hMm) ? 'x' : isRoll(drawing.wMm) ? 'y' : null
  if (!across) return null
  const length = across === 'x' ? drawing.wMm : drawing.hMm
  // The epsilon keeps a length that is an exact multiple from growing an empty last strip.
  const n = Math.max(1, Math.ceil(length / A4_TILE_STRIP_MM - 1e-6))
  const M = A4_TILE_MARGIN_MM
  const tiles: A4Tile[] = []
  for (let k = 0; k < n; k++) {
    const from = k * A4_TILE_STRIP_MM
    const span = Math.min(length, from + A4_TILE_STRIP_MM) - from
    const head = title ? `${title}  ·  ` : ''
    const lead =
      k === 0
        ? `${head}sheet 1 of ${n}`
        : `${head}sheet ${k + 1} of ${n}  ·  trim this edge on the marks, lay it over sheet ${k}`
    const trail = k < n - 1 ? `sheet ${k + 2} overlaps here` : undefined
    if (across === 'x') {
      const sheet = { wMm: 210, hMm: 297 }
      const cutMarks = [M, M + span].flatMap((x) => [
        { x1: x, y1: MARK_FROM_MM, x2: x, y2: MARK_TO_MM },
        { x1: x, y1: sheet.hMm - MARK_FROM_MM, x2: x, y2: sheet.hMm - MARK_TO_MM }
      ])
      const labels: TileLabel[] = [{ text: lead, x: M - LABEL_INSET_MM, y: sheet.hMm / 2, vertical: true }]
      if (trail) labels.push({ text: trail, x: M + span + LABEL_INSET_MM + 1.8, y: sheet.hMm / 2, vertical: true })
      tiles.push({
        sheet,
        src: { x: from, y: 0, w: span, h: drawing.hMm },
        at: { x: M, y: (sheet.hMm - drawing.hMm) / 2 },
        cutMarks,
        labels
      })
    } else {
      const sheet = { wMm: 297, hMm: 210 }
      const cutMarks = [M, M + span].flatMap((y) => [
        { x1: MARK_FROM_MM, y1: y, x2: MARK_TO_MM, y2: y },
        { x1: sheet.wMm - MARK_FROM_MM, y1: y, x2: sheet.wMm - MARK_TO_MM, y2: y }
      ])
      const labels: TileLabel[] = [{ text: lead, x: sheet.wMm / 2, y: M - LABEL_INSET_MM, vertical: false }]
      if (trail) labels.push({ text: trail, x: sheet.wMm / 2, y: M + span + LABEL_INSET_MM + 1.8, vertical: false })
      tiles.push({
        sheet,
        src: { x: 0, y: from, w: drawing.wMm, h: span },
        at: { x: (sheet.wMm - drawing.wMm) / 2, y: M },
        cutMarks,
        labels
      })
    }
  }
  return tiles
}
