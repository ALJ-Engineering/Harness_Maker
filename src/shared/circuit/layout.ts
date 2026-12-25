import type { Endpoint, HarnessDocument, Id, Rail, Vec2, Wire } from '../model/schema'
import { endpointHandleId } from '../model/endpoints'
import type { Rect } from '../print/sheet'
import { estimateTextWidthMm, wrapAll } from '../print/text'
import { unitName } from './edit'
import {
  BOTTOM_RAIL_Y,
  CELLS_X,
  CELLS_Y,
  COL_W,
  COLS,
  FRAME,
  GRID,
  ROW_H,
  ROWS,
  SHEET,
  TABLE_BAND,
  TOP_RAIL_Y,
  unitRect
} from './grid'
import { routeSheet, type Blocked, type RoutePin, type RouteRequest } from './route'
import { CONTACT_SYMBOLS, type PinDir } from './symbols/pins'
import { resolveUnits, type CircuitCatalog, type CircuitUnits, type ResolvedUnit, type UnitPin } from './units'
import { classifyWires, effectivePlacements, type WireClass } from './wires'

/**
 * Everything on each sheet of the PLC schematic, as data in mm: what is printed
 * inside the frame except the title strip, the column numbers and the symbols.
 * What does not fit is still there in some form, and named in `crowded`.
 */

export interface PlacedText {
  text: string
  x: number // the anchor, on the baseline
  y: number
  size: number
  anchor: 'start' | 'middle' | 'end'
  rotated: boolean // a quarter turn to the left about (x, y): reads upwards
  box: Rect // what it covers, turned or not
  of: string // `wire:<id>`, `unit:<ownerId>:<key>`, `rail:<id>`, `table:<ownerId>` or `link:<wireId>`
}

export interface DrawnWire {
  wireId: Id
  part: 'whole' | 'from' | 'to' // `from` and `to` are the two arrows of a wire that is not one line
  points: Vec2[]
  arrow: boolean // at the last point
}

export interface ContactRow {
  unit: string
  terminals: string
  ref: string | null // null = unused
}

export interface SheetLayout {
  number: number
  title: string
  /** `x`, `y` is the corner of the first cell; `rect` is null for a point. */
  units: { unit: ResolvedUnit; x: number; y: number; rect: Rect | null }[]
  /** Lines over the full width of the cells. */
  rails: { rail: Rail; y: number }[]
  wires: DrawnWire[]
  dots: Vec2[]
  /** Every printed text, those of `tables` and `links` too. */
  texts: PlacedText[]
  /** A long table is several entries. */
  tables: { ownerId: Id; unit: string; rect: Rect; rows: ContactRow[] }[]
  /** One without room is in `crowded` in full, and its `rect` is empty. */
  links: { wireId: Id; railId: Id; from: string; to: string; label: string; rect: Rect }[]
  crowded: string[]
}

export interface CircuitResult {
  sheets: SheetLayout[]
  units: CircuitUnits
  classes: Map<Id, WireClass>
  notDrawn: { wireId: Id; from: string; to: string }[]
  missingSymbols: string[] // part numbers without a record
}

/** Null when there is something to draw, else the text shown in the app and used to refuse an export. */
export function circuitEmptyReason(doc: HarnessDocument): string | null {
  if (!doc.connectors.length) return 'This harness has no connectors yet, so there is nothing to draw.'
  if (!doc.circuit?.placements.length)
    return 'No sheets yet. Press Generate in Document Properties, or run the circuit-generate operation.'
  return null
}

/** A wire end as the schematic names it: `K1:A1`, a splice's or end mark's designator, `CBL1 shield`. */
export function wireEndName(doc: HarnessDocument, ep: Endpoint): string {
  switch (ep.type) {
    case 'cavity':
      for (const c of doc.connectors)
        for (const cavity of c.cavities) if (cavity.id === ep.cavityId) return `${c.designator}:${cavity.position}`
      return '?'
    case 'splice':
      return doc.splices.find((s) => s.id === ep.spliceId)?.designator ?? '?'
    case 'freeTerminal':
      return doc.freeTerminals.find((t) => t.id === ep.terminalId)?.designator ?? '?'
    case 'shield':
      return `${doc.cables.find((c) => c.id === ep.cableId)?.name ?? '?'} shield`
  }
}

// ───────────────────────────────── texts ────────────────────────────────

const WIRE_SIZE = 2.2
const TAG_SIZES = [2.5, 2, 1.6]
const SMALL = 2
/** Of the text size: above the baseline, below it, and from one line to the next. */
const ASCENT = 0.75
const DESCENT = 0.2
const LEADING = 1.1
/** From a wire to its own label. */
const GAP = 0.3

/** The estimate counts a capital as a digit, which leaves `RD 18 AWG` a tenth too short. */
function widthMm(text: string, size: number): number {
  let em = 0
  for (const ch of text) {
    if (/[A-EGHKN-SU-Y]/.test(ch)) em += 0.1
    else if (/[─▸◂]/.test(ch)) em += 0.4
  }
  return estimateTextWidthMm(text, size) + em * size
}

/** `wrapAll` to lines that are no wider than this by `widthMm`. */
const wrap = (text: string, size: number, maxMm: number): string[] =>
  widthMm(text, size) <= maxMm ? [text] : wrapAll(text, size, maxMm * 0.88)

const thickness = (lines: number, size: number): number => (ASCENT + DESCENT + (lines - 1) * LEADING) * size

/** Lines of text as one block: `rect` is what they cover, `anchor` how they line up in it. */
interface Block {
  rect: Rect
  anchor: PlacedText['anchor']
  rotated: boolean
  /** More lines than planned go up (or left, when turned) instead of down (or right). */
  grows?: 'back'
}

function textLine({ rect, anchor, rotated }: Block, line: number, text: string, size: number, of: string): PlacedText {
  const w = widthMm(text, size)
  const down = (ASCENT + line * LEADING) * size
  const share = anchor === 'start' ? 0 : anchor === 'middle' ? 0.5 : 1
  const x = rotated ? rect.x + down : rect.x + share * rect.w
  const y = rotated ? rect.y + (1 - share) * rect.h : rect.y + down
  const [ascent, tall] = [ASCENT * size, (ASCENT + DESCENT) * size]
  const box = rotated
    ? { x: x - ascent, y: y - (1 - share) * w, w: tall, h: w }
    : { x: x - share * w, y: y - ascent, w, h: tall }
  return { text, x, y, size, anchor, rotated, box, of }
}

const textLines = (block: Block, lines: string[], size: number, of: string): PlacedText[] =>
  lines.map((text, i) => textLine(block, i, text, size, of))

const flat = (rect: Rect, anchor: Block['anchor'] = 'start'): Block => ({ rect, anchor, rotated: false })

// ─────────────────────────────── geometry ───────────────────────────────

/** True if two rectangles are closer than the gaps, or overlap. */
const near = (a: Rect, b: Rect, gapX = 0, gapY = gapX): boolean =>
  a.x < b.x + b.w + gapX && b.x < a.x + a.w + gapX && a.y < b.y + b.h + gapY && b.y < a.y + a.h + gapY

const span = (a: Vec2, b: Vec2): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y)
})
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by })
const within = (r: Rect, area: Rect): boolean =>
  r.x >= area.x && r.y >= area.y && r.x + r.w <= area.x + area.w && r.y + r.h <= area.y + area.h
const samePoint = (a: Vec2, b: Vec2): boolean => a.x === b.x && a.y === b.y
const segmentsOf = (points: Vec2[]): [Vec2, Vec2][] => points.slice(1).map((p, i) => [points[i], p])

const STEP: Record<Exclude<PinDir, 'any'>, Vec2> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  down: { x: 0, y: 1 },
  up: { x: 0, y: -1 }
}
const from = (p: Vec2, d: Vec2, mm: number): Vec2 => ({ x: p.x + d.x * mm, y: p.y + d.y * mm })

/** Where wires, rails and their texts may be. */
const DRAWING: Rect = { x: FRAME + 0.5, y: 16, w: SHEET.wMm - 2 * FRAME - 1, h: TABLE_BAND.y - 16 }

/** A placed unit and what wires and texts keep off: its rectangle, or a little room round a point. */
interface Symbol {
  unit: ResolvedUnit
  area: Blocked
}

const unitOf = (u: ResolvedUnit): string => `unit:${u.ownerId}:${u.key}`

/** What is on a sheet so far, for finding room. */
class Scene {
  readonly texts: PlacedText[] = []
  private readonly symbols: { rect: Rect; of: string }[] = []
  private readonly lines: { rect: Rect; of: string; keys: string[]; likely: boolean }[] = []
  private readonly kept = new Map<object, Rect>()

  /** `keys`: the terminals of an arrow, whose other wires may touch it. `likely`: a guess at a wire still to be routed. */
  addLine(points: Vec2[], of: string, keys: string[] = [], likely = false): void {
    for (const [a, b] of segmentsOf(points)) this.lines.push({ rect: span(a, b), of, keys, likely })
  }

  /** Keeps a place free until `release`. */
  keep(owner: object, rect: Rect): void {
    this.kept.set(owner, rect)
  }

  release(owner: object): void {
    this.kept.delete(owner)
  }

  addSymbol({ unit, area }: Symbol): void {
    this.symbols.push({ rect: area, of: unitOf(unit) })
  }

  addTexts(texts: PlacedText[]): void {
    this.texts.push(...texts)
  }

  /** True if a text of `of` may be here. It keeps further from lines beside it than from those at its ends. */
  free(box: Rect, of: string, rotated: boolean): boolean {
    const [gapX, gapY] = rotated ? [0.8, 0.08] : [0.08, 0.8]
    return (
      within(box, DRAWING) &&
      !this.symbols.some((s) => s.of !== of && near(box, s.rect, 0.1)) &&
      !this.texts.some((t) => near(box, t.box, 0.15)) &&
      ![...this.kept.values()].some((r) => near(box, r, 0.15)) &&
      !this.lines.some((l) => (l.of === of ? near(box, l.rect, 0.15) : near(box, l.rect, gapX, gapY)))
    )
  }

  freeAll(texts: PlacedText[]): boolean {
    return texts.every((t) => this.free(t.box, t.of, t.rotated))
  }

  /** True if an arrow from a terminal touches no arrow or likely wire of another one, and no symbol but at that terminal. */
  clear(points: Vec2[], key: string, likely = true): boolean {
    return segmentsOf(points).every(([a, b]) => {
      const s = span(a, b)
      const touches = (r: Rect): boolean => near(s, r, 1e-6)
      return (
        within(s, DRAWING) &&
        !this.lines.some((l) => l.keys.length > 0 && (likely || !l.likely) && !l.keys.includes(key) && touches(l.rect)) &&
        !this.symbols.some(
          ({ rect }) => touches(rect) && !(samePoint(a, points[0]) && !near(span(from(a, unitStep(a, b), 2.5), b), rect, 1e-6))
        )
      )
    })
  }
}

const unitStep = (a: Vec2, b: Vec2): Vec2 => ({ x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) })

// ──────────────────────────────── a unit ────────────────────────────────

/** The top-left corner of the room for a device's name and reference beside its symbol, and the width of it. */
function tagRoom(u: ResolvedUnit): { x: number; y: number; w: number } {
  // A motor's circle leaves the lower corner free; three poles leave the space after the first.
  if (u.symbol === 'motor1' || u.symbol === 'motor3') return { x: 5.4, y: 23.4, w: 8 }
  if (u.symbol === 'contact3' || u.symbol === 'breaker3') return { x: 8.6, y: 11.2, w: 7.2 }
  return { x: 5.4, y: 8.1, w: 13 }
}

/**
 * The texts in and beside a symbol: `-K1`, a reference, and each pin's label.
 * The symbol art has to keep clear of them. `fits` is false if two overlap.
 */
function unitTexts(u: ResolvedUnit, corner: Vec2, rect: Rect, ref: string | null): { texts: PlacedText[]; fits: boolean } {
  const of = unitOf(u)
  const texts: PlacedText[] = []
  let fits = true
  const clear = (list: PlacedText[], area: Rect): boolean =>
    list.every((t) => within(t.box, area) && !texts.some((o) => near(t.box, o.box, 0.1)))
  /** The first variant with room, else the first of all. */
  const put = (variants: PlacedText[][], area: Rect): void => {
    const found = variants.find((v) => clear(v, area))
    if (!found) fits = false
    texts.push(...(found ?? variants[0] ?? []))
  }

  const tall = thickness(1, SMALL)
  /** A label's lines, going into the symbol from its top or bottom pin. */
  const label = (p: UnitPin, x: number, w: number, anchor: Block['anchor']): PlacedText[] => {
    const lines = wrap(p.label, SMALL, w)
    const h = thickness(lines.length, SMALL)
    const y = p.dir === 'up' ? rect.y + 0.4 : rect.y + rect.h - 0.4 - h
    return textLines(flat({ x, y, w, h }, anchor), lines, SMALL, of)
  }

  // Beside a lead there is room to 2.3 mm outside the symbol; the wires start at 2.5.
  const beside: Rect = { x: rect.x, y: rect.y, w: rect.w + 2.3, h: rect.h }
  for (const dir of ['up', 'down', 'left', 'right'] as const) {
    const row = u.pins.filter((p) => p.dir === dir && p.label !== '')
    row.forEach((p, i) => {
      const x = corner.x + p.x
      const y = corner.y + p.y
      if (dir === 'left' || dir === 'right') {
        // Under the pin's level, so that it stays clear of a top pin's label. A motor has its circle there.
        const w = u.symbol === 'box' ? 12 : 6
        const lines = wrap(p.label, SMALL, w)
        const h = thickness(lines.length, SMALL)
        const top = u.symbol === 'box' ? y - 0.1 : y - 0.4 - h
        const at = { x: dir === 'left' ? x + 0.7 : x - 0.7 - w, y: top, w, h }
        put([textLines(flat(at, dir === 'left' ? 'start' : 'end'), lines, SMALL, of)], rect)
        return
      }
      const before = i > 0 ? corner.x + row[i - 1].x : null
      const after = i + 1 < row.length ? corner.x + row[i + 1].x : null
      if (u.symbol === 'box') {
        // Under the pin, halfway to the next one at most.
        const left = before === null ? rect.x + 0.5 : (before + x) / 2 + 0.2
        const right = after === null ? rect.x + rect.w - 0.5 : (after + x) / 2 - 0.2
        const w = Math.min(right - left, Math.max(...wrap(p.label, SMALL, right - left).map((l) => widthMm(l, SMALL))))
        const start = Math.min(Math.max(x - w / 2, left), right - w)
        put([label(p, start, w + 1e-6, 'middle')], rect)
        return
      }
      const right = (after ?? beside.x + beside.w) - 0.9 - (x + 0.9) + (after === null ? 0.9 : 0)
      const left = x - 0.9 - ((before ?? rect.x) + (before === null ? 0 : 0.9))
      const full = widthMm(p.label, SMALL)
      const variants: PlacedText[][] = []
      if (full <= right) variants.push(label(p, x + 0.9, full, 'start'))
      if (full <= left) variants.push(label(p, x - 0.9 - full, full, 'end'))
      variants.push(label(p, x + 0.9, right, 'start'), label(p, x - 0.9 - left, left, 'end'))
      put(variants, beside)
    })
  }

  // The name, smaller when it is long, with the reference under it.
  const tag = `-${u.designator}`
  const room = u.symbol === 'box' ? { x: 0, y: 0, w: rect.w - 2 } : tagRoom(u)
  const size = TAG_SIZES.find((s) => wrap(tag, s, room.w).length <= 2) ?? TAG_SIZES.at(-1)!
  const lines = wrap(tag, size, room.w)
  const h = thickness(lines.length, size)
  const both = (x: number, y: number, w: number, anchor: Block['anchor']): PlacedText[] => [
    ...textLines(flat({ x, y, w, h }, anchor), lines, size, of),
    ...(ref === null ? [] : [textLine(flat({ x, y: y + h + 0.3, w, h: tall }, anchor), 0, ref, SMALL, of)])
  ]
  if (u.symbol !== 'box') {
    put([both(corner.x + room.x, corner.y + room.y, room.w, 'start')], rect)
    return { texts, fits }
  }
  const total = h + (ref === null ? 0 : 0.3 + tall)
  const middle = rect.y + (rect.h - total) / 2
  const w = Math.max(...lines.map((l) => widthMm(l, size)), ref === null ? 0 : widthMm(ref, SMALL))
  const variants: PlacedText[][] = []
  // From the middle outwards, the centre first at each height.
  for (let dy = 0; dy < rect.h / 2; dy += 0.5)
    for (const y of dy ? [middle - dy, middle + dy] : [middle])
      for (let dx = 0; dx < (rect.w - w) / 2; dx += 2.5)
        for (const x of dx ? [-dx, dx] : [0]) variants.push(both(rect.x + (rect.w - w) / 2 + x, y, w, 'middle'))
  put(variants.length ? variants : [both(rect.x + 1, middle, rect.w - 2, 'middle')], rect)
  return { texts, fits }
}

/** Places for the name of a junction, end mark or shield: around the point. Their art stays within 2 mm of it. */
function pointTexts(u: ResolvedUnit, p: Vec2): PlacedText[][] {
  const size = TAG_SIZES[0]
  const off = u.symbol === 'junction' ? 0.9 : 2.2
  return [16, 34].flatMap((max) => {
    const lines = wrap(`-${u.pins[0].label}`, size, max)
    const w = Math.max(...lines.map((l) => widthMm(l, size)))
    const h = thickness(lines.length, size)
    const places: [number, number, Block['anchor']][] = [
      [0.8, -off - h, 'start'],
      [0.8, off, 'start'],
      [-0.8 - w, -off - h, 'end'],
      [-0.8 - w, off, 'end'],
      [2.4, -h / 2, 'start'],
      [-2.4 - w, -h / 2, 'end'],
      [-w / 2, -2.4 - h, 'middle'],
      [-w / 2, 2.4, 'middle']
    ]
    return places.map(([dx, dy, anchor]) =>
      textLines(flat({ x: p.x + dx, y: p.y + dy, w, h }, anchor), lines, size, unitOf(u))
    )
  })
}

// ─────────────────────────────── one wire ───────────────────────────────

/** A straight piece of a wire with nothing but this wire on it, inside the longer piece it belongs to. */
interface Run {
  along: Vec2 // unit vector, right or down
  start: Vec2 // of the whole piece
  length: number
  own: [number, number] // from `start`
}

/** The straight pieces of a wire, the longest first. `shared`: how much of its two ends it shares with others. */
function runsOf(points: Vec2[], shared: [number, number] = [0, 0]): Run[] {
  const segments = segmentsOf(points)
  return segments
    .map(([a, b], i): Run => {
      const r = span(a, b)
      const length = r.w + r.h
      const forward = b.x > a.x || b.y > a.y
      const cut = [i === 0 ? shared[0] : 0, i === segments.length - 1 ? shared[1] : 0]
      const [lo, hi] = forward ? cut : [cut[1], cut[0]]
      return { along: r.w > 0 ? { x: 1, y: 0 } : { x: 0, y: 1 }, start: { x: r.x, y: r.y }, length, own: [lo, length - hi] }
    })
    .filter((r) => r.own[1] > r.own[0])
    .sort((a, b) => b.own[1] - b.own[0] - (a.own[1] - a.own[0]))
}

/** Lines of text beside a run, with their middle `at` mm from its start. Side 0 is above or left of it. */
function besideRun(run: Run, at: number, side: 0 | 1, lines: string[], of: string): PlacedText[] {
  const w = Math.max(...lines.map((l) => widthMm(l, WIRE_SIZE)))
  const h = thickness(lines.length, WIRE_SIZE)
  const { x, y } = from(run.start, run.along, at)
  const across = side === 0 ? -GAP - h : GAP
  const rotated = run.along.y === 1
  const rect = rotated ? { x: x + across, y: y - w / 2, w: h, h: w } : { x: x - w / 2, y: y + across, w, h }
  return textLines({ rect, anchor: 'middle', rotated }, lines, WIRE_SIZE, of)
}

interface LabelSpot {
  run: Run
  at: number
  side: 0 | 1
  lines: string[]
}

/** Middles from the middle of a range outwards: every 2.5 mm, then those in between. */
function* middles(lo: number, hi: number): Generator<number> {
  const middle = (lo + hi) / 2
  if (hi < lo) return
  yield middle
  for (const first of [GRID, GRID / 2])
    for (let d = first; middle + d <= hi; d += GRID) {
      yield middle + d
      yield middle - d
    }
}

/**
 * Where a wire's text could go, best first: in one line beside its longest run,
 * then beside a run it shares part of, then wrapped, then longer than the run.
 */
function* labelSpots(runs: Run[], text: string): Generator<LabelSpot> {
  const beside = function* (run: Run, lines: string[], lo: number, hi: number): Generator<LabelSpot> {
    for (const at of middles(lo, hi)) for (const side of [0, 1] as const) yield { run, at, side, lines }
  }
  const long = widthMm(text, WIRE_SIZE)
  for (const run of runs) yield* beside(run, [text], run.own[0] + long / 2, run.own[1] - long / 2)
  for (const max of [Infinity, 34, 24, 16, 12, 8]) {
    if (max !== Infinity && long <= max) continue
    const lines = wrap(text, WIRE_SIZE, max)
    const w = Math.max(...lines.map((l) => widthMm(l, WIRE_SIZE)))
    for (const run of runs) yield* beside(run, lines, Math.max(run.own[0], w / 2), Math.min(run.own[1], run.length - w / 2))
  }
  for (const max of [Infinity, 24])
    if (max === Infinity || long > max) for (const run of runs) yield* beside(run, wrap(text, WIRE_SIZE, max), ...run.own)
}

// ─────────────────────────────── arrows ─────────────────────────────────

/** An end of a wire on a sheet. */
interface PinEnd extends RoutePin {
  cell: number // the column it is in
}

/** The end of a wire that is not one line: an arrow that names the other end. */
interface Stub {
  wire: Wire
  part: DrawnWire['part']
  at: PinEnd | { rail: Rail; y: number; near: number }
  text: string
}

/** Places for a block of `w` × `h` at the end of an arrow. */
function arrowBlocks(points: Vec2[], w: number, h: number): Block[] {
  const start = points[0]
  const tip = points.at(-1)!
  const knee = points.at(-2)!
  const d = unitStep(knee, tip)
  const block = (x: number, y: number, anchor: Block['anchor'], back = false): Block => ({
    rect: { x, y, w, h },
    anchor,
    rotated: false,
    ...(back && { grows: 'back' })
  })
  const turned = (x: number, y: number, anchor: Block['anchor'], back = false): Block => ({
    rect: { x, y, w: h, h: w },
    anchor,
    rotated: true,
    ...(back && { grows: 'back' })
  })
  if (d.x === 0) {
    const up = d.y < 0
    const y = (size: number): number => (up ? start.y - 0.25 - size : start.y + 0.25)
    const anchor = up ? 'start' : 'end'
    return [
      block(tip.x + 0.9, y(h), 'start', up),
      block(tip.x - 0.9 - w, y(h), 'end', up),
      turned(tip.x + 0.9, y(w), anchor),
      turned(tip.x - 0.9 - h, y(w), anchor, true),
      block(tip.x - w / 2, up ? tip.y - 0.5 - h : tip.y + 0.5, 'middle', up)
    ]
  }
  const right = d.x > 0
  const anchor = right ? 'start' : 'end'
  const half = thickness(1, WIRE_SIZE) / 2
  const beyond = right ? tip.x + 0.8 : tip.x - 0.8 - w
  const beside = right ? knee.x + 0.9 : knee.x - 0.9 - w
  const across = right ? tip.x + 0.5 - h : tip.x - 0.5
  return [
    block(beyond, tip.y - half, anchor),
    block(beyond, tip.y + half - h, anchor, true),
    block(beside, tip.y + 0.9, anchor),
    block(beside, tip.y - 0.9 - h, anchor, true),
    turned(across, tip.y - 0.9 - w, 'start', right),
    turned(across, tip.y + 0.9, 'end', right)
  ]
}

/**
 * The lines an arrow can take out of a pin: straight, or straight and then to a
 * side if the pin has other wires. The short straight ones fit between two pins
 * that face each other.
 */
function arrowShapes(pin: PinEnd, alone: boolean): Vec2[][] {
  const dirs = pin.dir === 'any' ? (['right', 'left', 'down', 'up'] as const) : [pin.dir]
  const straight = (mm: number): Vec2[][] => dirs.map((d) => [{ x: pin.x, y: pin.y }, from(pin, STEP[d], mm)])
  if (alone) return [...straight(2 * GRID), ...straight(GRID)]
  const bent = [5, 2.5].flatMap((reach) =>
    [5, 2.5, 7.5].flatMap((out) =>
      dirs.flatMap((d) =>
        [1, -1].map((side) => {
          const knee = from(pin, STEP[d], out)
          const across = STEP[d].x === 0 ? { x: side, y: 0 } : { x: 0, y: side }
          return [{ x: pin.x, y: pin.y }, knee, from(knee, across, reach)]
        })
      )
    )
  )
  return [...(pin.dir === 'any' ? straight(2 * GRID) : []), ...bent, ...straight(GRID)]
}

// ─────────────────────────────── the sheets ─────────────────────────────

/** A placed unit. */
interface Place {
  unit: ResolvedUnit
  sheet: number
  column: number
  row: number
}

/** What every sheet needs to know about the whole. */
interface Whole {
  doc: HarnessDocument
  units: CircuitUnits
  classes: Map<Id, WireClass>
  places: Map<ResolvedUnit, Place>
  /** By sheet index: the rails its wires land on, those with a line first. */
  rails: { drawn: { rail: Rail; y: number }[]; left: Rail[] }[]
  name(ep: Endpoint): string
  title(wire: Wire): string // both ends, for a message
  label(wire: Wire): string
  /** As wide as most labels of that gauge, so that a colour alone moves nothing else. */
  usual(wire: Wire): string
  core(wire: Wire): string | null
}

const cellCorner = (column: number, row: number): Vec2 => ({ x: CELLS_X + column * COL_W, y: CELLS_Y + row * ROW_H })
const refOf = (place: Place, pin?: UnitPin): string =>
  `${place.sheet}.${place.column + (pin ? Math.floor(pin.x / COL_W) : 0)}`

/** Where a wire end is: on a placed unit's pin, or on a rail. */
function endOf(all: Whole, ep: Endpoint): { place: Place; pin: UnitPin } | { rail: Rail } | null {
  const hit = all.units.at(ep)
  if (!hit || 'rail' in hit) return hit
  const place = all.places.get(hit.unit)
  return place ? { place, pin: hit.pin } : null
}

export function layoutCircuit(doc: HarnessDocument, catalog?: CircuitCatalog): CircuitResult {
  const units = resolveUnits(doc, catalog)
  const classes = classifyWires(doc, units)
  const sheets = doc.circuit?.sheets ?? []
  const sheetNumber = new Map(sheets.map((s, i) => [s.id, i + 1]))
  const places = new Map<ResolvedUnit, Place>()
  for (const p of effectivePlacements(doc, units)) {
    const unit = units.get(p.ownerId, p.unit)!
    places.set(unit, { unit, sheet: sheetNumber.get(p.sheetId)!, column: p.column, row: p.row })
  }

  const names = new Map<string, string>()
  const markers = new Map<Id, string[]>()
  for (const { kind, target, text } of doc.labels)
    if (kind === 'wireMarker' && target.type === 'wire' && text.trim())
      markers.set(target.wireId, [...(markers.get(target.wireId) ?? []), text.trim()])
  const cableOf = new Map(doc.cables.flatMap((c) => c.coreWireIds.map((id) => [id, c])))
  const colour = ({ color }: Wire): string => [color.base, ...(color.stripes ?? [])].join('/')

  const size = ({ gauge }: Wire): string => `${gauge.value} ${gauge.unit === 'mm2' ? 'mm²' : gauge.unit}`
  const marker = (wire: Wire): string => [...new Set(markers.get(wire.id))].join(' / ')

  const all: Whole = {
    doc,
    units,
    classes,
    places,
    rails: sheets.map(() => ({ drawn: [], left: [] })),
    name(ep) {
      const key = endpointHandleId(ep)
      const known = names.get(key)
      if (known !== undefined) return known
      const name = wireEndName(doc, ep)
      names.set(key, name)
      return name
    },
    title: (wire) => wire.ends.map((ep) => all.name(ep)).join(' – '),
    label: (wire) => marker(wire) || `${colour(wire)} ${size(wire)}`,
    usual: (wire) => marker(wire) || `BN ${size(wire)}`,
    core: (wire) => (cableOf.has(wire.id) ? `${cableOf.get(wire.id)!.name} ${colour(wire)}` : null)
  }

  // The rails on each sheet: those a wire between a unit and a rail lands on.
  const landed = sheets.map(() => new Set<Id>())
  for (const wire of doc.wires) {
    if (classes.get(wire.id) !== 'rail') continue
    const ends = wire.ends.map((ep) => endOf(all, ep)!)
    const rail = ends.find((e) => 'rail' in e) as { rail: Rail }
    const pin = ends.find((e) => 'place' in e) as { place: Place }
    landed[pin.place.sheet - 1].add(rail.rail.id)
  }
  landed.forEach((ids, i) => {
    for (const [side, ys] of [
      ['top', TOP_RAIL_Y],
      ['bottom', BOTTOM_RAIL_Y]
    ] as const) {
      const rails = doc.circuit!.rails.filter((r) => r.side === side && ids.has(r.id))
      all.rails[i].drawn.push(...rails.slice(0, ys.length).map((rail, n) => ({ rail, y: ys[n] })))
      all.rails[i].left.push(...rails.slice(ys.length))
    }
  })

  // A link inside a rail goes to the first sheet with that rail, else to the first sheet.
  const links = sheets.map((): { wire: Wire; rail: Rail }[] => [])
  const notDrawn: CircuitResult['notDrawn'] = []
  for (const wire of doc.wires) {
    const kind = classes.get(wire.id)
    if (kind === 'not-drawn' || (kind === 'rail-link' && !sheets.length)) {
      const [a, b] = wire.ends
      notDrawn.push({ wireId: wire.id, from: all.name(a), to: all.name(b) })
    } else if (kind === 'rail-link') {
      const rails = wire.ends.map((ep) => (units.at(ep) as { rail: Rail }).rail)
      const first = landed.findIndex((ids) => rails.some((r) => ids.has(r.id)))
      const rail = rails.find((r) => landed[first]?.has(r.id)) ?? rails[0]
      links[Math.max(0, first)].push({ wire, rail })
    }
  }

  return {
    sheets: sheets.map((s, i) => layoutSheet(all, i + 1, s.title ?? '', links[i])),
    units,
    classes,
    notDrawn,
    missingSymbols: [...new Set(units.missingRecords.map((m) => m.partNumber))]
  }
}

/** The unit a unit refers to: a contact to its coil, any other to the device's first placed one. */
function referenceOf(all: Whole, u: ResolvedUnit): string | null {
  const placed = all.units.list.filter((o) => o.ownerId === u.ownerId && all.places.has(o))
  const isContact = (o: ResolvedUnit): boolean => (CONTACT_SYMBOLS as readonly string[]).includes(o.symbol)
  const coil = placed.find((o) => o.symbol === 'coil')
  if (coil && isContact(u)) return refOf(all.places.get(coil)!)
  // A coil has a table of its contacts.
  if (u.symbol === 'coil' && all.units.list.some((o) => o.ownerId === u.ownerId && isContact(o))) return null
  return placed[0] === u ? null : refOf(all.places.get(placed[0])!)
}

function layoutSheet(all: Whole, number: number, title: string, links: { wire: Wire; rail: Rail }[]): SheetLayout {
  const { drawn: rails, left } = all.rails[number - 1]
  const crowded: string[] = []
  const railY = new Map(rails.map(({ rail, y }) => [rail.id, y]))

  // ── Symbols and their texts
  const placed = all.units.list.flatMap((unit) => {
    const place = all.places.get(unit)
    if (place?.sheet !== number) return []
    const corner = cellCorner(place.column, place.row)
    return [{ unit, ...corner, rect: unitRect(unit, place.column, place.row), place }]
  })
  const symbolTexts: PlacedText[] = []
  for (const { unit, x, y, rect, place } of placed) {
    const name = unitName(unit.designator, unit.key)
    if (place.column + unit.cols > COLS || place.row + unit.rows > ROWS) crowded.push(`${name} runs off the sheet.`)
    if (!rect) continue
    const { texts, fits } = unitTexts(unit, { x, y }, rect, referenceOf(all, unit))
    symbolTexts.push(...texts)
    if (!fits) crowded.push(`No room for the texts of ${name}.`)
  }
  const symbols = placed.map(({ unit, x, y, rect }): Symbol => {
    // A point's own wires reach it; the others keep off it.
    const [p] = unit.pins
    return {
      unit,
      area: rect ?? { ...grow({ x: x + p.x, y: y + p.y, w: 0, h: 0 }, 2), key: endpointHandleId(p.endpoint!) }
    }
  })
  placed.forEach((a, i) => {
    for (const b of placed.slice(i + 1))
      if (a.rect && b.rect && near(a.rect, b.rect))
        crowded.push(`${unitName(a.unit.designator, a.unit.key)} and ${unitName(b.unit.designator, b.unit.key)} overlap.`)
  })
  for (const rail of left) {
    const room = rail.side === 'top' ? `${TOP_RAIL_Y.length} rails at the top` : `${BOTTOM_RAIL_Y.length} at the bottom`
    crowded.push(`Rail ${rail.name} has no line here: a sheet has room for ${room}. Its wires end in arrows.`)
  }

  // ── The wires of this sheet: lines to route, and arrows
  const requests: { wire: Wire; request: RouteRequest; ends: (PinEnd | { rail: Rail })[] }[] = []
  const given: Stub[] = []
  const pinEnd = (ep: Endpoint, { place, pin }: { place: Place; pin: UnitPin }): PinEnd => {
    const corner = cellCorner(place.column, place.row)
    return {
      key: endpointHandleId(ep),
      x: corner.x + pin.x,
      y: corner.y + pin.y,
      dir: pin.dir,
      cell: place.column + Math.floor(pin.x / COL_W)
    }
  }
  /** What an arrow to this end says. */
  const farText = (ep: Endpoint): string => {
    const end = endOf(all, ep)!
    return `${all.name(ep)} ▸ ${'rail' in end ? end.rail.name : refOf(end.place, end.pin)}`
  }
  for (const wire of all.doc.wires) {
    const kind = all.classes.get(wire.id)
    if (kind === 'not-drawn' || kind === 'rail-link') continue
    const ends = wire.ends.map((ep) => {
      const end = endOf(all, ep)!
      return 'rail' in end ? end : { ...pinEnd(ep, end), sheet: end.place.sheet }
    })
    if (!ends.some((e) => 'sheet' in e && e.sheet === number)) continue
    if (kind === 'cross-sheet') {
      ends.forEach((at, i) => {
        if ('sheet' in at && at.sheet === number)
          given.push({ wire, part: i === 0 ? 'from' : 'to', at, text: farText(wire.ends[1 - i]) })
      })
      continue
    }
    const [a, b] = 'rail' in ends[0] ? [ends[1], ends[0]] : ends
    const pin = a as PinEnd
    const y = 'rail' in b ? railY.get(b.rail.id) : undefined
    if ('rail' in b && y === undefined)
      given.push({ wire, part: 'whole', at: pin, text: farText(wire.ends[ends.indexOf(b)]) })
    else requests.push({ wire, ends, request: { wireId: wire.id, from: pin, to: 'rail' in b ? { railY: y! } : b } })
  }

  // ── Route. A wire that fails becomes two arrows, and then the rest is done again round them.
  const failed = new Set<Id>()
  let arrows: PlacedArrow[] = []
  let routes = new Map<Id, Vec2[]>()
  for (;;) {
    const lines = requests.filter((r) => !failed.has(r.wire.id))
    const stubs = [
      ...given,
      ...requests
        .filter((r) => failed.has(r.wire.id))
        .flatMap(({ wire, ends }): Stub[] => {
          const pin = ends.find((e): e is PinEnd => 'key' in e)!
          return ends.map((end, i) => ({
            wire,
            part: i === 0 ? 'from' : 'to',
            at: 'rail' in end ? { rail: end.rail, y: railY.get(end.rail.id)!, near: pin.x } : end,
            text: farText(wire.ends[1 - i])
          }))
        })
    ]
    arrows = placeArrows(
      all,
      stubs,
      lines.map((l) => l.request),
      symbols,
      symbolTexts,
      rails
    )
    const blocked = [...symbols.map((s) => s.area), ...arrows.flatMap(arrowBlocked)]
    const result = routeSheet(blocked, lines.map((l) => l.request))
    routes = result.routes
    if (!result.failed.length) break
    for (const id of result.failed) failed.add(id)
  }
  for (const { wire } of requests)
    if (failed.has(wire.id)) crowded.push(`No free way for wire ${all.title(wire)}, so it is drawn as two arrows.`)

  const wires: DrawnWire[] = [
    ...requests.flatMap(({ wire, ends }): DrawnWire[] => {
      const points = routes.get(wire.id)
      if (!points) return []
      return [{ wireId: wire.id, part: 'whole', points: 'rail' in ends[0] ? [...points].reverse() : points, arrow: false }]
    }),
    ...arrows.map(({ stub, points }): DrawnWire => ({ wireId: stub.wire.id, part: stub.part, points, arrow: true }))
  ]
  const order = new Map(all.doc.wires.map((w, i) => [w.id, i]))
  wires.sort((a, b) => order.get(a.wireId)! - order.get(b.wireId)!)

  // ── Texts, each in the room the ones before it leave
  const scene = new Scene()
  for (const s of symbols) scene.addSymbol(s)
  scene.addTexts(symbolTexts)
  for (const { rail, y } of rails) scene.addLine(railLine(y), `rail:${rail.id}`)
  for (const w of wires) scene.addLine(w.points, `wire:${w.wireId}`)
  const labels = new LabelWriter(all, scene, crowded)
  for (const a of arrows) scene.keep(a, a.block.rect)
  for (const a of arrows) labels.onArrow(a)
  for (const { unit, x, y, rect } of placed) {
    if (rect) continue
    const variants = pointTexts(unit, { x: x + unit.pins[0].x, y: y + unit.pins[0].y })
    const found = variants.find((v) => scene.freeAll(v))
    if (!found) crowded.push(`No room for the name of ${unitName(unit.designator, unit.key)}.`)
    scene.addTexts(found ?? variants[0])
  }

  const joints = railJoints(all, wires, rails)
  for (const { rail, y } of rails) railTexts(all, scene, crowded, number, rail, y, joints)
  labels.onLines(wires.filter((w) => !w.arrow))

  const { tables, rows, texts } = tableBand(all, placed, links, crowded)
  return {
    number,
    title,
    units: placed.map(({ unit, x, y, rect }) => ({ unit, x, y, rect })),
    rails,
    wires,
    dots: dotsOf(all, wires, joints),
    texts: [...scene.texts, ...texts],
    tables,
    links: rows,
    crowded
  }
}

const railLine = (y: number): Vec2[] => [
  { x: CELLS_X, y },
  { x: CELLS_X + COLS * COL_W, y }
]

interface PlacedArrow {
  stub: Stub
  points: Vec2[]
  /** The first line names the far end; the wire's label goes under it. */
  block: Block
  fits: boolean
}

/** Every arrow with its text, chosen before the wires are routed so that these leave them alone. */
function placeArrows(
  all: Whole,
  stubs: Stub[],
  lines: RouteRequest[],
  symbols: Symbol[],
  symbolTexts: PlacedText[],
  rails: { rail: Rail; y: number }[]
): PlacedArrow[] {
  const scene = new Scene()
  for (const s of symbols) scene.addSymbol(s)
  scene.addTexts(symbolTexts)
  for (const { rail, y } of rails) scene.addLine(railLine(y), `rail:${rail.id}`)

  // The way each routed wire is likely to leave its pins.
  const uses = new Map<string, number>()
  const use = (key: string): void => void uses.set(key, (uses.get(key) ?? 0) + 1)
  for (const { wireId, from: a, to } of lines) {
    const pins: RoutePin[] = 'railY' in to ? [a] : [a, to]
    for (const pin of pins) {
      use(pin.key)
      if (pin.dir === 'any') continue
      const far: Vec2 = 'railY' in to ? { x: a.x, y: to.railY } : pin === a ? to : a
      const d = STEP[pin.dir]
      const direct =
        samePoint(unitStep(pin, far), d) && !symbols.some((s) => near(span(from(pin, d, 2.5), from(far, d, -2.5)), s.area))
      const keys = direct ? pins.map((p) => p.key) : [pin.key]
      scene.addLine([pin, direct ? far : from(pin, d, 7.5)], `wire:${wireId}`, keys, true)
    }
  }
  // The least each arrow needs.
  for (const stub of stubs) {
    const { at } = stub
    if ('rail' in at) continue
    use(at.key)
    if (at.dir !== 'any') scene.addLine([at, from(at, STEP[at.dir], GRID)], `wire:${stub.wire.id}`, [at.key], true)
  }

  const block = (stub: Stub): { w: number; h: number } => ({
    w: Math.max(widthMm(stub.text, WIRE_SIZE), Math.min(14, widthMm(all.usual(stub.wire), WIRE_SIZE))),
    h: thickness(all.core(stub.wire) === null ? 2 : 3, WIRE_SIZE)
  })
  const of = (stub: Stub): string => `wire:${stub.wire.id}`
  /** The first free place for the text of an arrow: if it can, one that leaves the lines between the columns open. */
  const room = (stub: Stub, points: Vec2[]): Block | undefined => {
    const { w, h } = block(stub)
    const blocks = arrowBlocks(points, w, h).filter((b) => scene.free(b.rect, of(stub), b.rotated))
    const cell = 'key' in stub.at ? stub.at.cell : Math.floor((points[0].x - CELLS_X) / COL_W)
    const left = CELLS_X + cell * COL_W
    return blocks.find((b) => b.rect.x >= left + 1 && b.rect.x + b.rect.w <= left + COL_W - 1) ?? blocks[0]
  }

  const placed = new Map<Stub, PlacedArrow>()
  const keyOf = (stub: Stub): string => ('key' in stub.at ? stub.at.key : of(stub))
  const settle = (stub: Stub, points: Vec2[], found: Block | undefined): void => {
    const { w, h } = block(stub)
    const at = found ?? arrowBlocks(points, w, h)[0]
    // An arrow that still touches another terminal's looks like a joint.
    const arrow = { stub, points, block: at, fits: found !== undefined && scene.clear(points, keyOf(stub), false) }
    // The whole block: the wire's label goes under the name.
    scene.keep(arrow, at.rect)
    placed.set(stub, arrow)
  }
  /** When no line is free: the one of another arrow of that pin, else the shortest that touches no other terminal's arrow. */
  const poor = (stub: Stub, shapes: Vec2[][]): Vec2[] =>
    shapes.find((s) => scene.clear(s, keyOf(stub))) ??
    [...shapes].reverse().find((s) => scene.clear(s, keyOf(stub), false)) ??
    shapes.at(-1)!

  // Arrows that can only go one way are there first. The others then choose, and the texts of the first come last.
  const straight: [Stub, Vec2[]][] = []
  const free: [Stub, Vec2[][]][] = []
  for (const stub of stubs) {
    const { at } = stub
    const shapes = 'rail' in at ? railArrows(at) : arrowShapes(at, uses.get(at.key) === 1)
    if ('rail' in at || at.dir === 'any' || uses.get(at.key)! > 1) free.push([stub, shapes])
    else {
      const points = poor(stub, shapes)
      straight.push([stub, points])
      scene.addLine(points, of(stub), [at.key])
    }
  }
  for (const [stub, shapes] of free) {
    const key = keyOf(stub)
    // Two arrows of one pin share the way to their knee and nothing more.
    const taken = [...placed.values()].filter((p) => keyOf(p.stub) === key).map((p) => polyline(p.points))
    let points: Vec2[] | undefined
    let found: Block | undefined
    for (const s of shapes) {
      const [knee, tip] = [s.at(-2)!, s.at(-1)!]
      if (!scene.clear(s, key) || taken.some((t) => near(span(from(knee, unitStep(knee, tip), 1), tip), t, 1e-6))) continue
      points ??= s
      found = room(stub, s)
      if (!found) continue
      points = s
      break
    }
    points ??= poor(stub, shapes)
    scene.addLine(points, of(stub), [key])
    settle(stub, points, found ?? room(stub, points))
  }
  for (const [stub, points] of straight) settle(stub, points, room(stub, points))
  return stubs.map((s) => placed.get(s)!)
}

/** The box round a line. */
function polyline(points: Vec2[]): Rect {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  return span({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) })
}

/** Lines from a rail to the edge of the cells, the one nearest the wire's other end first. */
function railArrows({ rail, y, near: x }: { rail: Rail; y: number; near: number }): Vec2[][] {
  const end = rail.side === 'top' ? CELLS_Y : CELLS_Y + ROWS * ROW_H
  const count = (COLS * COL_W) / GRID - 1
  return Array.from({ length: count }, (_, i) => CELLS_X + (i + 1) * GRID)
    .sort((a, b) => Math.abs(a - x) - Math.abs(b - x) || a - b)
    .map((at) => [
      { x: at, y },
      { x: at, y: end }
    ])
}

/** What the routed wires keep off: the arrow, and its text if that has a place of its own. */
function arrowBlocked({ stub: { at }, points, block, fits }: PlacedArrow): Blocked[] {
  const text = fits ? [grow(block.rect, 0.4)] : []
  const key = 'key' in at ? at.key : undefined
  const [start, knee, tip] = points
  if (!tip) return [{ ...span(start, knee), key }, ...text]
  // The pin's other wires may use the way to the knee, not what comes after it.
  return [{ ...span(start, knee), key }, span(from(knee, unitStep(knee, tip), 1), tip), ...text]
}

/** Writes the labels of the wires of one sheet. */
class LabelWriter {
  constructor(
    private readonly all: Whole,
    private readonly scene: Scene,
    private readonly crowded: string[]
  ) {}

  /** The far end's name, then the wire's label under it, or else beside the arrow. */
  onArrow(arrow: PlacedArrow): void {
    const { stub, points, block } = arrow
    const { wire } = stub
    const of = `wire:${wire.id}`
    const label = this.all.label(wire)
    const core = this.all.core(wire)
    this.scene.release(arrow)
    const { rect, rotated, grows } = block
    for (const max of [Infinity, rotated ? rect.h : rect.w, 34]) {
      const lines = [stub.text, ...wrap(label, WIRE_SIZE, max), ...(core === null ? [] : [core])]
      const more = grows ? (rotated ? rect.w : rect.h) - thickness(lines.length, WIRE_SIZE) : 0
      const at = { ...block, rect: { ...rect, x: rect.x + (rotated ? more : 0), y: rect.y + (rotated ? 0 : more) } }
      const texts = textLines(at, lines, WIRE_SIZE, of)
      if (!this.scene.freeAll(texts)) continue
      this.scene.addTexts(texts)
      return
    }
    this.scene.addTexts([textLine(block, 0, stub.text, WIRE_SIZE, of)])
    if (!arrow.fits) this.crowded.push(`No room for the arrow of wire ${this.all.title(wire)}.`)
    for (const text of core === null ? [label] : [label, core]) this.write(wire, text, runsOf(points))
  }

  /** Beside the wires. Those with the least room choose first. */
  onLines(wires: DrawnWire[]): void {
    const byId = new Map(this.all.doc.wires.map((w) => [w.id, w]))
    /** The wire from each of its ends, with the terminal there. A rail is none. */
    const fromEnds = (w: DrawnWire): { key: string | null; points: Vec2[] }[] =>
      byId.get(w.wireId)!.ends.map((ep, i) => ({
        key: 'rail' in (this.all.units.at(ep) ?? {}) ? null : endpointHandleId(ep),
        points: i === 0 ? w.points : [...w.points].reverse()
      }))
    const byPin = new Map<string, { wireId: Id; points: Vec2[] }[]>()
    for (const w of wires)
      for (const { key, points } of fromEnds(w))
        if (key !== null) byPin.set(key, [...(byPin.get(key) ?? []), { wireId: w.wireId, points }])
    const list = wires.map((w) => {
      const [first, last] = fromEnds(w).map(({ key, points }) => {
        const others = (key === null ? [] : byPin.get(key)!).filter((o) => o.wireId !== w.wireId)
        return Math.max(0, ...others.map((o) => sharedStart(points, o.points)))
      })
      return { wire: byId.get(w.wireId)!, runs: runsOf(w.points, [first, last]) }
    })
    const room = (runs: Run[]): number => (runs.length ? runs[0].own[1] - runs[0].own[0] : 0)
    for (const { wire, runs } of [...list].sort((a, b) => room(a.runs) - room(b.runs))) {
      const core = this.all.core(wire)
      if (core === null || !this.pair(wire, this.all.label(wire), core, runs)) {
        const side = this.write(wire, this.all.label(wire), runs)
        if (core !== null) this.write(wire, core, runs, side)
      }
    }
  }

  /** Two texts across the wire from each other. */
  private pair(wire: Wire, text: string, core: string, runs: Run[]): boolean {
    const of = `wire:${wire.id}`
    for (const { run, at, side, lines } of labelSpots(runs, text)) {
      if (lines.length > 1) return false
      const first = besideRun(run, at, side, lines, of)
      if (!this.scene.freeAll(first)) continue
      const second = besideRun(run, at, side === 0 ? 1 : 0, [core], of)
      if (!this.scene.freeAll(second)) continue
      this.scene.addTexts([...first, ...second])
      return true
    }
    return false
  }

  /** Writes a text in the first free place, not on side `besides` if it can. Returns its side. */
  private write(wire: Wire, text: string, runs: Run[], besides?: 0 | 1): 0 | 1 {
    const of = `wire:${wire.id}`
    let first: LabelSpot | undefined
    for (const other of besides === undefined ? [false] : [true, false])
      for (const spot of labelSpots(runs, text)) {
        first ??= spot
        if (other && spot.side === besides) continue
        const lines = besideRun(spot.run, spot.at, spot.side, spot.lines, of)
        if (!this.scene.freeAll(lines)) continue
        this.scene.addTexts(lines)
        return spot.side
      }
    this.crowded.push(`No room for the label ${text} of wire ${this.all.title(wire)}.`)
    if (first) this.scene.addTexts(besideRun(first.run, first.at, first.side, first.lines, of))
    return first?.side ?? 0
  }
}

/** How far two lines from one point are the same line. */
function sharedStart(a: Vec2[], b: Vec2[]): number {
  if (!samePoint(unitStep(a[0], a[1]), unitStep(b[0], b[1]))) return 0
  const length = (p: Vec2[]): number => Math.abs(p[1].x - p[0].x) + Math.abs(p[1].y - p[0].y)
  return Math.min(length(a), length(b))
}

/** Where a wire meets a rail, and the splice it lands on. */
interface Joint {
  wire: Wire
  at: Vec2
  rail: Rail
  spliceId: Id
}

function railJoints(all: Whole, wires: DrawnWire[], rails: { rail: Rail; y: number }[]): Joint[] {
  const byId = new Map(all.doc.wires.map((w) => [w.id, w]))
  return wires.flatMap((w) => {
    const wire = byId.get(w.wireId)!
    return wire.ends.flatMap((ep, i): Joint[] => {
      const hit = all.units.at(ep)
      if (!hit || !('rail' in hit) || (w.part === 'from' && i === 1) || (w.part === 'to' && i === 0)) return []
      const at = w.arrow || i === 0 ? w.points[0] : w.points.at(-1)!
      const { rail, spliceId } = hit
      return rails.some((r) => r.rail.id === rail.id && r.y === at.y) ? [{ wire, at, rail, spliceId }] : []
    })
  })
}

/** A rail's name, the sheets before and after, and the splice at each joint. */
function railTexts(
  all: Whole,
  scene: Scene,
  crowded: string[],
  number: number,
  rail: Rail,
  y: number,
  joints: Joint[]
): void {
  const of = `rail:${rail.id}`
  const [left, right] = [CELLS_X + 0.6, CELLS_X + COLS * COL_W - 0.6]
  const above = (text: string, size: number, x: number, anchor: Block['anchor']): PlacedText => {
    const [w, h] = [widthMm(text, size), thickness(1, size)]
    return textLine(flat({ x: anchor === 'end' ? x - w : x, y: y - 0.35 - h, w, h }, anchor), 0, text, size, of)
  }
  const put = (variants: PlacedText[], what: string): PlacedText => {
    const found = variants.find((t) => scene.freeAll([t]))
    if (!found) crowded.push(`No room for ${what}.`)
    scene.addTexts([found ?? variants[0]])
    return found ?? variants[0]
  }
  const along = (text: string, start: number, end: number, anchor: 'start' | 'end'): PlacedText[] => {
    const step = start < end ? 1.25 : -1.25
    const count = Math.floor((end - start) / step) + 1
    return Array.from({ length: count }, (_, i) => above(text, WIRE_SIZE, start + i * step, anchor))
  }

  const name = put(along(rail.name, left, right, 'start'), `the name of rail ${rail.name}`)
  const on = all.rails.flatMap((r, i) => (r.drawn.some((d) => d.rail.id === rail.id) ? [i + 1] : []))
  const before = on.filter((n) => n < number).at(-1)
  const after = on.find((n) => n > number)
  if (before !== undefined)
    put(
      along(`◂ ${before}.${COLS - 1}`, name.box.x + name.box.w + 1.5, right, 'start'),
      `the sheet before on rail ${rail.name}`
    )
  if (after !== undefined) put(along(`${after}.0 ▸`, right, left, 'end'), `the sheet after on rail ${rail.name}`)

  if (rail.spliceIds.length < 2) return
  for (const { wire, at, rail: other, spliceId } of joints) {
    if (other !== rail) continue
    const text = all.name({ type: 'splice', spliceId })
    const [w, h] = [widthMm(text, SMALL), thickness(1, SMALL)]
    const below = (x: number, anchor: Block['anchor']): PlacedText =>
      textLine(flat({ x, y: y + 0.4, w, h }, anchor), 0, text, SMALL, of)
    put(
      [
        above(text, SMALL, at.x + 0.9, 'start'),
        above(text, SMALL, at.x - 0.9, 'end'),
        below(at.x + 0.9, 'start'),
        below(at.x - 0.9 - w, 'end')
      ],
      `the name of splice ${text} where wire ${all.title(wire)} meets rail ${rail.name}`
    )
  }
}

/** A dot at every rail joint and wherever three or more lines from one terminal meet. */
function dotsOf(all: Whole, wires: DrawnWire[], joints: Joint[]): Vec2[] {
  const byId = new Map(all.doc.wires.map((w) => [w.id, w]))
  const byKey = new Map<string, DrawnWire[]>()
  for (const w of wires)
    byId.get(w.wireId)!.ends.forEach((ep, i) => {
      if ((w.part === 'from' && i === 1) || (w.part === 'to' && i === 0) || 'rail' in (all.units.at(ep) ?? {})) return
      const key = endpointHandleId(ep)
      byKey.set(key, [...(byKey.get(key) ?? []), w])
    })
  const dots = new Map<string, Vec2>()
  const add = (p: Vec2): void => void dots.set(`${p.x},${p.y}`, { x: p.x, y: p.y })
  for (const j of joints) add(j.at)
  for (const group of byKey.values()) {
    if (group.length < 2) continue
    const segments = group.flatMap((w) => segmentsOf(w.points))
    for (const p of group.flatMap((w) => w.points)) {
      const sides = new Set<string>()
      for (const [a, b] of segments)
        if (near({ ...p, w: 0, h: 0 }, span(a, b), 1e-6))
          for (const q of [a, b]) if (!samePoint(p, q)) sides.add(Object.values(unitStep(p, q)).join())
      if (sides.size >= 3) add(p)
    }
  }
  return [...dots.values()]
}

/** The terminals of a contact: `13–14`, `1–2, 3–4, 5–6`, `11–12/14`. */
function contactTerminals(u: ResolvedUnit): string {
  const t = (key: string): string => u.pins.find((p) => p.key === key)?.label ?? ''
  if (u.symbol === 'contact3') return `${t('in1')}–${t('out1')}, ${t('in2')}–${t('out2')}, ${t('in3')}–${t('out3')}`
  if (u.symbol === 'changeover') return `${t('com')}–${t('nc')}/${t('no')}`
  return `${t('1')}–${t('2')}`
}

/** Under the rails: a table of contacts for each coil, then the wires inside the rails. */
function tableBand(
  all: Whole,
  placed: { unit: ResolvedUnit; place: Place }[],
  links: { wire: Wire; rail: Rail }[],
  crowded: string[]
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
    const most = Math.floor((TABLE_BAND.h - 3 * pad) / lineH) - 1
    const parts: (typeof list)[] = [[]]
    for (const item of list) {
      const used = parts.at(-1)!.reduce((n, i) => n + i.lines, 0)
      if (used > 0 && used + item.lines > most) parts.push([])
      parts.at(-1)!.push(item)
    }
    for (const part of parts) {
      const count = part.reduce((n, i) => n + i.lines, 0)
      const rect = take(place.column, (count + 1) * lineH + 2 * pad)
      if (!rect) {
        const contents = part.map((i) => `${i.row.terminals} ${i.where}`).join('; ')
        crowded.push(`No room for the contacts of ${unitName(coil.designator, coil.key)}: ${contents}.`)
        continue
      }
      const line = (n: number, x: number, text: string): PlacedText =>
        textLine(flat({ x: rect.x + pad + x, y: rect.y + pad + n * lineH, w: width, h: lineH }), 0, text, SMALL, of)
      const [tag] = wrap(`-${coil.designator}`, SMALL, width)
      texts.push(line(0, 0, tag))
      let n = 1
      for (const { cells, lines } of part) {
        cells.forEach((cell, c) => cell.forEach((text, i) => texts.push(line(n + i, c * (width / 2), text))))
        n += lines
      }
      tables.push({ ownerId: coil.ownerId, unit: coil.key, rect, rows: part.map((i) => i.row) })
    }
  }

  for (const { wire, rail } of links) {
    const [a, b] = wire.ends.map((ep) => all.name(ep))
    const label = all.label(wire)
    const lines = wrap(`${a} ── ${label} ── ${b}`, SMALL, width)
    const rect = take(0, lines.length * lineH)
    if (rect) texts.push(...textLines(flat(rect), lines, SMALL, `link:${wire.id}`))
    else crowded.push(`No room for the link ${a} – ${b} of rail ${rail.name} (${label}).`)
    const nowhere: Rect = { x: CELLS_X + 1, y: TABLE_BAND.y, w: 0, h: 0 }
    rows.push({ wireId: wire.id, railId: rail.id, from: a, to: b, label, rect: rect ?? nowhere })
  }
  return { tables, rows, texts }
}
