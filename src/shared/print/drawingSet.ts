/**
 * Assembles the full printable drawing set. It is TWO page sets, not one:
 *
 *   part 0  the drawing: for a formboard the one 1:1 page, at whatever paper
 *           the document's `drawing.sheet` asks for (`template.ts` / `board.ts`),
 *           for a PLC schematic its A3 sheets (`circuit/pages.ts`);
 *   part 1  the Bill of Materials, Wiring Table and Cutlist, always at
 *           `DOCUMENT_PAGE_SHEET` (A4 landscape), framed by the shared
 *           header/footer (`frame.ts`).
 *
 * They are separate because they are different paper sizes and a `PageSet`
 * carries exactly one sheet — the drawing is printed at 1:1 on whatever size
 * that takes, while the tables are reading matter that belongs on A4 whatever
 * the drawing needs. The main process renders one PDF per part and merges
 * them, so `Page N of M` has to run CONTINUOUSLY across the parts: the drawing
 * comes first and the document pages count on from it.
 *
 * Two-pass build, as before: pass 1 paginates every table section against the
 * frame's `content` rect (which does not depend on the page numbers printed in
 * it) to learn how many pages each section needs; pass 2 renders every page
 * with the real `pageNo`/`pageCount` and `sectionIndex`/`sectionCount` now that
 * the total page count `M` is known.
 */
import type { DrawingType, HarnessDocument, Id } from '../model/schema'
import { circuitFindings } from '../circuit/findings'
import { circuitEmptyReason, layoutCircuit, type CircuitDrawing, type CircuitResult } from '../circuit/layout'
import { buildCircuitPages, circuitPageCount } from '../circuit/pages'
import type { CircuitCatalog } from '../circuit/units'
import { wireTitle } from '../circuit/wireNames'
import { isCircuit } from '../model/circuitLayout'
import { computeFormboard } from '../model/formboard'
import { planBoard, type BoardPlan, type PartImages } from './board'
import { renderPageFrame, wrapPage } from './frame'
import type { BoardOverlap } from './overlaps'
import type { Page, PageSet } from './pageModel'
import { DOCUMENT_PAGE_SHEET, sheetMm, type SheetMm } from './sheet'
import { renderBoardPage } from './template'
import { bomPageTable, cutlistTable, wiringTable, type TableSpec } from './tableData'
import { paginateRows, renderTable, tableWidth, TABLE_STYLE_PAGE, type Column, type Row } from './tables'
import type { PrintBranding } from './titleBlock'

/** Narrows every column's `wMm` proportionally so the table fits `maxW`. */
function scaleCols(cols: Column[], maxW: number): Column[] {
  const w = tableWidth(cols)
  if (w <= maxW) return cols
  const factor = maxW / w
  return cols.map((c) => ({ ...c, wMm: c.wMm * factor }))
}

/** One table section's per-page layout, computed once and reused across both passes. */
interface SectionPlan {
  name: string
  cols: Column[]
  chunks: Row[][]
}

/** Paginates one BOM/Wiring/Cutlist table against the content rect a real page would have. */
function planSection(
  name: string,
  spec: TableSpec,
  sheet: SheetMm,
  tb: HarnessDocument['drawing']['titleBlock'],
  branding: PrintBranding
): SectionPlan {
  // Page numbers/section counts are dummies here: `content` (the only thing we
  // need) does not depend on them — see `renderPageFrame`.
  const { content } = renderPageFrame({
    sheet,
    tb,
    branding,
    section: name,
    sectionIndex: 1,
    sectionCount: 1,
    pageNo: 1,
    pageCount: 1
  })
  const cols = scaleCols(spec.cols, content.w)
  const chunks = paginateRows(spec.rows, cols, TABLE_STYLE_PAGE, content.h)
  return { name, cols, chunks }
}

/** The export dialog's line for what the one sheet cuts off (`outside-sheet:<kind>:<id>`), every kind counted together. */
export function outsideSheetLine(warnings: string[]): string | undefined {
  const n = warnings.filter((w) => w.startsWith('outside-sheet:')).length
  return n > 0 ? `⚠ ${n} item(s) outside the drawing sheet — choose a larger sheet or move them` : undefined
}

/**
 * The plan's warnings as one line, for the canvas badge.
 *
 * Nothing PRINTS this: the drawing page's info strip is two rows of captions
 * with no room for a warning band, and a warning belongs on screen where it can
 * be fixed anyway. What each one is, is in the findings (`boardFindings`).
 */
export function warningsCentre(plan: Pick<BoardPlan, 'warnings' | 'overlaps'>): string | undefined {
  const n = plan.overlaps.length
  const parts = [n > 0 ? `⚠ ${n} overlap(s)` : undefined, outsideSheetLine(plan.warnings)]
  return parts.filter(Boolean).join(' · ') || undefined
}

/**
 * The "n bodies have no part picture" note for the export UI. Not a warning —
 * a picture is optional and most harnesses will never have one for every part —
 * so it is a plain count, and `undefined` (nothing to say) when there are none.
 */
export function pictureInfoLine(n: number): string | undefined {
  return n ? `${n} bod${n === 1 ? 'y has' : 'ies have'} no picture` : undefined
}

/** The parts a PLC schematic draws as plain boxes, in one line for the export UI. */
export function missingSymbolsLine(partNumbers: string[]): string | undefined {
  return partNumbers.length ? `No symbol for: ${partNumbers.join(', ')}` : undefined
}

/** The drawing set as the export path needs it: one `PageSet` per paper size. */
export interface DrawingSetOutput {
  type: DrawingType
  /** `[ the 1:1 drawing page @ drawingSheet, or the PLC schematic @ A3; document pages @ A4 landscape ]`. */
  parts: PageSet[]
  /** Total pages across all parts — the `M` in every page's `Page N of M`. */
  pageCount: number
  /** Pages in part 0. */
  drawingPages: number
  /**
   * For the UI to show — never printed. `BoardPlan.warnings` of a formboard; the
   * findings of a PLC schematic, without those of the wires in `notDrawn`.
   */
  warnings: string[]
  /** `BoardPlan.overlaps`. */
  overlaps: BoardOverlap[]
  /** `BoardPlan.bodiesWithoutPicture` — drawn bodies with no part photo. */
  bodiesWithoutPicture: Id[]
  /** The wires a PLC schematic does not draw: `W12 A1:Q1 – K1:A1 (K1.coil has no place on a sheet)`. */
  notDrawn: string[]
  /** The part numbers a PLC schematic has no library record for, each once. */
  missingSymbols: string[]
  /** Why there is nothing to draw, and so nothing to export: part 0 has no pages. Else null. */
  empty: string | null
  /** The layout the pages of a PLC schematic show, so that `drawingFindings` need not compute it again. */
  circuit?: CircuitResult
}

/** Part 0 before the pages of the set are counted, and what there is to say about it. */
interface Drawing {
  sheet: SheetMm
  pages: number
  render: (pageCount: number) => Page[]
  about: Omit<DrawingSetOutput, 'parts' | 'pageCount' | 'drawingPages'>
}

function formboardDrawing(
  doc: HarnessDocument,
  sheet: SheetMm,
  branding: PrintBranding,
  images: PartImages
): Drawing {
  // The formboard layout is computed ONCE and handed to both the planner and
  // the renderer, so the drawing cannot be drawn from a different layout than the
  // one the block placement was solved against.
  const layout = computeFormboard(doc)
  const plan = planBoard(doc, sheet, layout, images)
  const { warnings, overlaps, bodiesWithoutPicture } = plan
  return {
    sheet,
    pages: 1,
    render: (pageCount) => [renderBoardPage(doc, plan, branding, layout, { pageNoStart: 1, pageCount })],
    about: { type: 'formboard', warnings, overlaps, bodiesWithoutPicture, notDrawn: [], missingSymbols: [], empty: null }
  }
}

function circuitDrawing(doc: HarnessDocument, branding: PrintBranding, circuit: CircuitResult): Drawing {
  const empty = circuitEmptyReason(doc)
  return {
    sheet: sheetMm({ paper: 'A3', orientation: 'landscape' }),
    pages: empty === null ? circuitPageCount(circuit) : 0,
    render: (pageCount) => (empty === null ? buildCircuitPages(doc, circuit, branding, pageCount) : []),
    about: {
      type: 'circuit',
      warnings: circuitFindings(doc, circuit)
        .filter((f) => f.ruleId !== 'circuit-wire-not-drawn')
        .map((f) => f.message),
      overlaps: [],
      bodiesWithoutPicture: [],
      notDrawn: circuit.notDrawn.map((n) => `${wireTitle(n)} (${n.reason})`),
      missingSymbols: circuit.missingSymbols,
      empty,
      circuit
    }
  }
}

/** The table sections after the drawing, in order. */
function sectionPlansOf(doc: HarnessDocument, branding: PrintBranding): SectionPlan[] {
  const tb = doc.drawing.titleBlock
  const sheet = sheetMm(DOCUMENT_PAGE_SHEET)
  return [
    planSection('Bill of Materials', bomPageTable(doc), sheet, tb, branding),
    planSection('Wiring Table', wiringTable(doc), sheet, tb, branding),
    planSection('Cutlist', cutlistTable(doc), sheet, tb, branding)
  ]
}

const pagesOf = (plans: SectionPlan[]): number => plans.reduce((sum, s) => sum + s.chunks.length, 0)

/** The `pageCount` of the set with this PLC schematic, which its sheets print, without building the set. */
export function circuitSetPageCount(doc: HarnessDocument, circuit: CircuitResult, branding: PrintBranding): number {
  return circuitPageCount(circuit) + pagesOf(sectionPlansOf(doc, branding))
}

/**
 * Builds the complete drawing set: the drawing → Bill of Materials → Wiring
 * Table → Cutlist, with consistent `Page N of M` / `<section> i of k` numbering
 * running across both parts. `drawing.type` decides what the drawing is, here
 * and nowhere else: a PLC schematic takes its symbols from `catalog`, and uses
 * neither `drawingSheet` nor `images`. Give one whose layout was already
 * computed with that layout.
 */
export function buildDrawingSet(
  given: HarnessDocument | CircuitDrawing,
  drawingSheet: SheetMm,
  branding: PrintBranding,
  images: PartImages = {},
  catalog?: CircuitCatalog
): DrawingSetOutput {
  // Asked by a field that every document has: a file may have a field of its own called `layout`.
  const { doc, layout } = 'connectors' in given ? { doc: given, layout: undefined } : given
  const tb = doc.drawing.titleBlock
  const docSheet = sheetMm(DOCUMENT_PAGE_SHEET)

  const drawing = isCircuit(doc)
    ? circuitDrawing(doc, branding, layout ?? layoutCircuit(doc, catalog))
    : formboardDrawing(doc, drawingSheet, branding, images)

  const sectionPlans = sectionPlansOf(doc, branding)
  const pageCount = drawing.pages + pagesOf(sectionPlans)

  // ── Part 1: the table sections, in order, counting on from the drawing. ──
  const docs: Page[] = []
  let pageNo = drawing.pages + 1
  for (const { name, cols, chunks } of sectionPlans) {
    const sectionCount = chunks.length
    chunks.forEach((rows, i) => {
      const frame = renderPageFrame({
        sheet: docSheet,
        tb,
        branding,
        section: name,
        sectionIndex: i + 1,
        sectionCount,
        pageNo,
        pageCount
      })
      const table = renderTable(frame.content.x, frame.content.y, cols, rows, TABLE_STYLE_PAGE).svg
      docs.push({ id: `${name}-${i + 1}`, section: name, svg: wrapPage(docSheet, frame.svg + table) })
      pageNo++
    })
  }

  return {
    ...drawing.about,
    parts: [
      { sheet: drawing.sheet, pages: drawing.render(pageCount) },
      { sheet: docSheet, pages: docs }
    ],
    pageCount,
    drawingPages: drawing.pages
  }
}
