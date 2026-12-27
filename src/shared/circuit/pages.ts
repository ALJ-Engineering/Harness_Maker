import { DEFAULT_CONFIDENTIALITY, type HarnessDocument, type Vec2 } from '../model/schema'
import { wrapPage } from '../print/frame'
import type { Page } from '../print/pageModel'
import { sheetMm, type Rect } from '../print/sheet'
import { fmt, svgText } from '../print/text'
import type { PrintBranding } from '../print/titleBlock'
import { CELLS_X, COL_W, COLS, FRAME, SHEET, STRIP } from './grid'
import type { CircuitResult, DrawnWire, SheetLayout } from './layout'
import { from, unitStep } from './scene'
import { DOT_R, symbolSvg } from './symbols/art'
import { flat, textLines, thickness, widthMm, wrap, type PlacedText } from './texts'
import { wireTitle } from './wireNames'

/**
 * The printed pages of the PLC schematic: `layoutCircuit`'s sheets as SVG, each in
 * a frame with the title strip, then the list of the wires that are not drawn.
 */

// Widths of lines: the ISO 128 series for A3, whose thinnest is for the symbols. The layout lets a text
// end 0.08 mm from the middle of a line, and its last letter about 0.1 mm before that: a thicker rail would touch it.
const RAIL = 0.35
const WIRE = 0.25
const BORDER = 0.5
const THIN = 0.2

/** The head of an arrow: its tip is the end of the wire. Texts beside an arrow start 0.9 mm from it. */
const HEAD = { length: 2, half: 0.6 }

const polyline = (points: Vec2[], width: number): string =>
  `<polyline points="${points.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' ')}" fill="none" stroke="#000" stroke-width="${width}"/>`
const straight = (x1: number, y1: number, x2: number, y2: number, width: number): string =>
  polyline([{ x: x1, y: y1 }, { x: x2, y: y2 }], width)
const border = ({ x, y, w, h }: Rect, width: number): string =>
  `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="none" stroke="#000" stroke-width="${width}"/>`

function textSvg({ text, x, y, size, anchor, rotated }: PlacedText): string {
  const svg = svgText(x, y, text, { size, anchor })
  return rotated ? `<g transform="rotate(-90 ${fmt(x)} ${fmt(y)})">${svg}</g>` : svg
}

/** Smaller than this a text of the strip goes on more lines first. */
const ONE_LINE_SIZES = [3.5, 3, 2.5]

/** A text of any length in a box: on one line if it can, else as large as it goes on several. It is never cut. */
function fitted(text: string, box: Rect, anchor: PlacedText['anchor'] = 'start', largest = ONE_LINE_SIZES[0]): string {
  const oneLine = ONE_LINE_SIZES.find((s) => s <= largest && widthMm(text, s) <= box.w)
  let size = oneLine ?? Math.min(largest, 3)
  let lines = oneLine ? [text] : wrap(text, size, box.w)
  while (thickness(lines.length, size) > box.h) {
    size *= 0.95
    lines = wrap(text, size, box.w)
  }
  const h = thickness(lines.length, size)
  const rect = { ...box, y: box.y + (box.h - h) / 2, h }
  return textLines(flat(rect, anchor), lines, size, '').map(textSvg).join('')
}

// ─────────────────────────────── frame and strip ────────────────────────

/** Height of a row of column numbers. */
const RULER_H = 4
/** The cells of the title strip, under the lower column numbers. */
const FIELDS: Rect = { x: FRAME, y: STRIP.y + RULER_H, w: SHEET.wMm - 2 * FRAME, h: STRIP.h - RULER_H }

/** The numbers of the columns, which the references on the sheets name. */
function ruler(y: number, edge: number): string {
  const columns = Array.from({ length: COLS }, (_, i) => CELLS_X + i * COL_W)
  return [
    straight(FRAME, edge, SHEET.wMm - FRAME, edge, THIN),
    ...columns.slice(1).map((x) => straight(x, y, x, y + RULER_H, THIN)),
    ...columns.map((x, i) => svgText(x + COL_W / 2, y + 2.9, String(i), { size: 2.5, anchor: 'middle' }))
  ].join('')
}

function strip(doc: HarnessDocument, branding: PrintBranding, sheetTitle: string, page: string): string {
  const tb = doc.drawing.titleBlock
  const fields: [width: number, caption: string, value: string | undefined][] = [
    [40, '', ''],
    [115, 'Title', tb?.title],
    [55, 'Part number', tb?.partNumber],
    [22, 'Revision', tb?.revision],
    [42, 'Drawn by', tb?.drawnBy?.name],
    [26, 'Date', tb?.drawnBy?.date],
    [60, 'Sheet title', sheetTitle],
    [40, '', page]
  ]
  const { y, h } = FIELDS
  const out = [straight(FRAME, y, SHEET.wMm - FRAME, y, BORDER)]
  let x = FIELDS.x
  for (const [w, caption, value] of fields) {
    if (x > FIELDS.x) out.push(straight(x, y, x, y + h, THIN))
    if (caption) out.push(svgText(x + 1.5, y + 2.6, caption, { size: 2 }))
    const room: Rect = { x: x + 1.5, y: y + 3.6, w: w - 3, h: h - 4.4 }
    if (caption) out.push(fitted(value?.trim() || '----', room))
    else if (value) out.push(fitted(value, room, 'middle'))
    x += w
  }
  if (branding.logoDataUri?.startsWith('data:image/'))
    out.push(
      `<image x="${FRAME + 2}" y="${fmt(y + 1.5)}" width="36" height="${fmt(h - 3)}" preserveAspectRatio="xMidYMid meet" href="${branding.logoDataUri}"/>`
    )
  return out.join('')
}

// ─────────────────────────────── a sheet ────────────────────────────────

function wireSvg({ points, arrow }: DrawnWire): string {
  if (!arrow) return polyline(points, WIRE)
  const tip = points.at(-1)!
  const d = unitStep(points.at(-2)!, tip)
  const base = from(tip, d, -HEAD.length)
  const corners = [tip, from(base, { x: d.y, y: d.x }, HEAD.half), from(base, { x: d.y, y: d.x }, -HEAD.half)]
  // The line ends inside the head, as it is wider than the tip.
  return (
    polyline([...points.slice(0, -1), from(tip, d, -HEAD.length / 2)], WIRE) +
    `<polygon points="${corners.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' ')}" fill="#000"/>`
  )
}

function sheetSvg({ units, rails, wires, dots, texts, tables }: SheetLayout): string {
  // As far from the frame as the name of the rail.
  const [left, right] = [CELLS_X + 0.6, CELLS_X + COLS * COL_W - 0.6]
  return [
    ruler(FRAME, FRAME + RULER_H),
    ruler(STRIP.y, STRIP.y),
    ...rails.map(({ y }) => straight(left, y, right, y, RAIL)),
    ...wires.map(wireSvg),
    ...units.map(({ unit, x, y }) => `<g transform="translate(${fmt(x)} ${fmt(y)})">${symbolSvg(unit)}</g>`),
    ...dots.map(({ x, y }) => `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${DOT_R}" fill="#000"/>`),
    ...tables.map(({ rect }) => border(rect, THIN)),
    ...texts.map(textSvg)
  ].join('')
}

// ─────────────────────────────── wires not drawn ────────────────────────

/** The list of the wires not drawn: the size of its text, and what a page holds. */
const LIST = { x: 15, y: 24, size: 2.5, lineH: 4, columns: 4, rows: 60, columnW: 97.5, pad: 1.5, indent: 4 }

/** The lines of the list, page by page and column by column. A name too long for its column takes several. */
function notDrawnPages({ notDrawn }: CircuitResult): { text: string; indent: number }[][][] {
  const columns: { text: string; indent: number }[][] = []
  for (const wire of notDrawn) {
    const lines = wrap(wireTitle(wire), LIST.size, LIST.columnW - 2 * LIST.pad - LIST.indent)
    // A wire is not split between columns unless it is longer than one.
    let full = !columns.length || columns.at(-1)!.length + Math.min(lines.length, LIST.rows) > LIST.rows
    lines.forEach((text, i) => {
      if (full) columns.push([])
      columns.at(-1)!.push({ text, indent: i === 0 ? 0 : LIST.indent })
      full = columns.at(-1)!.length === LIST.rows
    })
  }
  const pages = Math.ceil(columns.length / LIST.columns)
  return Array.from({ length: pages }, (_, i) => columns.slice(i * LIST.columns, (i + 1) * LIST.columns))
}

function notDrawnSvg(columns: { text: string; indent: number }[][], count: number, first: boolean): string {
  const heading = `Not drawn: ${count} ${count === 1 ? 'wire' : 'wires'}${first ? '' : ' (continued)'}`
  const { x, y, columnW, lineH, pad } = LIST
  const h = (Math.max(...columns.map((c) => c.length)) - 1) * lineH + LIST.size + 2 * pad
  return [
    svgText(x, y - 3, heading, { size: 5, weight: 'bold' }),
    border({ x, y, w: columns.length * columnW, h }, THIN),
    ...columns.slice(1).map((_, i) => straight(x + (i + 1) * columnW, y, x + (i + 1) * columnW, y + h, THIN)),
    ...columns.flatMap((lines, c) =>
      lines.map(({ text, indent }, i) =>
        svgText(x + c * columnW + pad + indent, y + pad + i * lineH + 0.85 * LIST.size, text, { size: LIST.size })
      )
    )
  ].join('')
}

// ─────────────────────────────── the set ────────────────────────────────

/** How many pages `buildCircuitPages` gives: one per sheet, and those of the wires not drawn. */
export function circuitPageCount(result: CircuitResult): number {
  return result.sheets.length + notDrawnPages(result).length
}

/** The titles of those pages. That of a sheet may be empty. */
export function circuitPageTitles(result: CircuitResult): string[] {
  return [...result.sheets.map((s) => s.title), ...notDrawnPages(result).map(() => 'Not drawn')]
}

/** Puts a page in its frame, with the title strip and the line under it. */
function framed(
  doc: HarnessDocument,
  branding: PrintBranding,
  pageCount: number
): (section: string, title: string, inner: string, number: number) => Page {
  const sheet = sheetMm({ paper: 'A3', orientation: 'landscape' })
  const frame: Rect = { x: FRAME, y: FRAME, w: SHEET.wMm - 2 * FRAME, h: SHEET.hMm - 2 * FRAME }
  const confidentiality = doc.drawing.titleBlock?.confidentiality ?? DEFAULT_CONFIDENTIALITY
  const under = fitted(confidentiality, { x: FRAME, y: SHEET.hMm - FRAME + 0.8, w: frame.w, h: 5 }, 'middle', 2.5)
  return (section, title, inner, number) => ({
    id: `schematic-${number}`,
    section,
    svg: wrapPage(sheet, border(frame, BORDER) + inner + strip(doc, branding, title, `sheet ${number} of ${pageCount}`) + under)
  })
}

/** The pages of the schematic, the first of the set. `pageCount` is that of the whole set. */
export function buildCircuitPages(
  doc: HarnessDocument,
  result: CircuitResult,
  branding: PrintBranding,
  pageCount: number
): Page[] {
  const page = framed(doc, branding, pageCount)
  const { sheets, notDrawn } = result
  return [
    ...sheets.map((s, i) => page('PLC schematic', s.title, sheetSvg(s), i + 1)),
    ...notDrawnPages(result).map((columns, i) =>
      page('Not drawn', 'Not drawn', notDrawnSvg(columns, notDrawn.length, i === 0), sheets.length + i + 1)
    )
  ]
}

/** Page `number` of them alone, counted from 1, for the screen: a long text in the title strip is slow to fit. */
export function buildCircuitPage(
  doc: HarnessDocument,
  result: CircuitResult,
  branding: PrintBranding,
  pageCount: number,
  number: number
): Page {
  const page = framed(doc, branding, pageCount)
  const { sheets, notDrawn } = result
  if (number <= sheets.length) return page('PLC schematic', sheets[number - 1].title, sheetSvg(sheets[number - 1]), number)
  const i = number - 1 - sheets.length
  return page('Not drawn', 'Not drawn', notDrawnSvg(notDrawnPages(result)[i], notDrawn.length, i === 0), number)
}
