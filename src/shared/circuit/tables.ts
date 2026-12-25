import type { Rail, Wire } from '../model/schema'
import type { Rect } from '../print/sheet'
import { unitName } from './edit'
import { CELLS_X, COL_W, COLS, TABLE_BAND } from './grid'
import type { ContactRow, SheetLayout } from './layout'
import { CONTACT_SYMBOLS } from './symbols/pins'
import { flat, LEADING, oneLine, SMALL, textLine, textLines, widthMm, wrap, type PlacedText } from './texts'
import type { ResolvedUnit } from './units'
import { refOf, unitRef, wireRef, type Note, type Place, type Whole } from './whole'

/** The terminals of a contact: `13–14`, `1–2, 3–4, 5–6`, `11–12/14`. */
function contactTerminals(u: ResolvedUnit): string {
  const t = (key: string): string => u.pins.find((p) => p.key === key)?.label ?? ''
  if (u.symbol === 'contact3') return `${t('in1')}–${t('out1')}, ${t('in2')}–${t('out2')}, ${t('in3')}–${t('out3')}`
  if (u.symbol === 'changeover') return `${t('com')}–${t('nc')}/${t('no')}`
  return `${t('1')}–${t('2')}`
}

/** The parts of a row in as few lines as they need. One is only broken if it is longer than a line. */
function inPieces(parts: (string | null)[], width: number): string[] {
  const lines: string[] = []
  for (const part of parts) {
    if (!part) continue
    const longer = `${lines.at(-1)} ${part}`
    if (lines.length && widthMm(longer, SMALL) <= width) lines[lines.length - 1] = longer
    else lines.push(...wrap(part, SMALL, width))
  }
  return lines
}

/** Under the rails: a table of contacts for each coil, then the wires inside the rails. */
export function tableBand(
  all: Whole,
  placed: { unit: ResolvedUnit; place: Place }[],
  links: { wire: Wire; rail: Rail }[],
  notes: Note[]
): { tables: SheetLayout['tables']; rows: SheetLayout['links']; texts: PlacedText[] } {
  const texts: PlacedText[] = []
  const tables: SheetLayout['tables'] = []
  const rows: SheetLayout['links'] = []
  const width = COL_W - 2
  const lineH = LEADING * SMALL
  const pad = 0.5

  // Every column of the sheet is filled from the top.
  const filled = new Array<number>(COLS).fill(0)
  const take = (column: number, h: number): Rect | null => {
    const away = (i: number): number => Math.abs(i - column)
    const nearest = Array.from({ length: COLS }, (_, i) => i).sort((a, b) => away(a) - away(b) || a - b)
    const at = nearest.find((i) => filled[i] + h <= TABLE_BAND.h - pad)
    if (at === undefined) return null
    const y = TABLE_BAND.y + pad + filled[at]
    filled[at] += h + 1
    return { x: CELLS_X + at * COL_W + 1, y, w: width, h }
  }

  for (const { unit: coil, place } of placed) {
    if (coil.symbol !== 'coil') continue
    const contacts = all.units.list.filter(
      (u) => u.ownerId === coil.ownerId && (CONTACT_SYMBOLS as readonly string[]).includes(u.symbol)
    )
    if (!contacts.length) continue
    const of = `table:${coil.ownerId}`
    const list = contacts.map((u) => {
      const at = all.places.get(u)
      const row: ContactRow = { unit: u.key, terminals: contactTerminals(u), ref: at ? refOf(at) : null }
      const where = `${row.unit} ${row.ref ?? 'unused'}`
      const cells = [wrap(row.terminals, SMALL, width / 2 - 1), wrap(where, SMALL, width / 2 - 1)]
      return { row, where, cells, lines: Math.max(cells[0].length, cells[1].length) }
    })
    // As many columns as it takes, each with the name on top.
    const heading = wrap(`-${coil.designator}`, SMALL, width)
    const most = Math.floor((TABLE_BAND.h - 3 * pad) / lineH) - heading.length
    const parts: (typeof list)[] = [[]]
    for (const item of list) {
      const used = parts.at(-1)!.reduce((n, i) => n + i.lines, 0)
      if (used > 0 && used + item.lines > most) parts.push([])
      parts.at(-1)!.push(item)
    }
    for (const part of parts) {
      const count = part.reduce((n, i) => n + i.lines, 0)
      const rect = take(place.column, (heading.length + count) * lineH + 2 * pad)
      if (!rect) {
        const contents = part.map((i) => `${i.row.terminals} ${i.where}`).join('; ')
        const text = `No room for the contacts of ${unitName(coil.designator, coil.key)}: ${contents}.`
        notes.push({ text, refs: [unitRef(all.doc, coil)] })
        continue
      }
      const line = (n: number, x: number, text: string): PlacedText =>
        textLine(flat({ x: rect.x + pad + x, y: rect.y + pad + n * lineH, w: width, h: lineH }), 0, text, SMALL, of)
      heading.forEach((text, i) => texts.push(line(i, 0, text)))
      let n = heading.length
      for (const { cells, lines } of part) {
        cells.forEach((cell, c) => cell.forEach((text, i) => texts.push(line(n + i, c * (width / 2), text))))
        n += lines
      }
      tables.push({ ownerId: coil.ownerId, unit: coil.key, rect, rows: part.map((i) => i.row) })
    }
  }

  for (const { wire, rail } of links) {
    const [a, b] = wire.ends.map((ep) => all.name(ep))
    const { number, text } = all.wire.inFull(wire)
    const label = oneLine({ number, text })
    const lines = inPieces([`${a} ──`, number, text, `── ${b}`], width)
    const rect = take(0, lines.length * lineH)
    if (rect) texts.push(...textLines(flat(rect), lines, SMALL, `link:${wire.id}`))
    else notes.push({ text: `No room for the link ${a} – ${b} of rail ${rail.name} (${label}).`, refs: [wireRef(wire)] })
    const nowhere: Rect = { x: CELLS_X + 1, y: TABLE_BAND.y, w: 0, h: 0 }
    rows.push({ wireId: wire.id, railId: rail.id, from: a, to: b, label, rect: rect ?? nowhere })
  }
  return { tables, rows, texts }
}
