import type { Id, Vec2, Wire } from '../model/schema'
import type { Rect } from '../print/sheet'
import { endpointHandleId } from '../model/endpoints'
import type { PlacedArrow } from './arrows'
import { GRID } from './grid'
import type { DrawnWire } from './layout'
import { from, samePoint, Scene, segmentsOf, span, unitStep, type Distances } from './scene'
import { oneLine, textLine, textLines, thickness, widthMm, WIRE_SIZE, wrapLabel, type Label, type PlacedText } from './texts'
import { wireRef, type Note, type Whole } from './whole'

/** The labels of wires and arrows. */

/** From a wire to its own label, over or left of it and under or right of it, where the capitals reach the edge of the text. */
const GAP = [0.3, 0.6]
/** The same for a level one beside an upright wire, as far as the names of terminals. */
const LEVEL_GAP = 0.8
/** From a label to a symbol, where its wire has the room. In the first channel beside a symbol it has not. */
const CLEAR = 0.4
/** What a label keeps where there is room. The lines of one label are 0.3 apart, so two labels closer than this read as one. */
const WELL_CLEAR: Distances = { toSymbols: CLEAR, toLabels: 1.5 }

const unnumbered = (text: string): Label => ({ number: null, text })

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

/** How far two lines from one point are the same line. */
function sharedStart(a: Vec2[], b: Vec2[]): number {
  if (!samePoint(unitStep(a[0], a[1]), unitStep(b[0], b[1]))) return 0
  const length = (p: Vec2[]): number => Math.abs(p[1].x - p[0].x) + Math.abs(p[1].y - p[0].y)
  return Math.min(length(a), length(b))
}

/** Lines of text beside a run, with their middle `at` mm from its start. Side 0 is above or left of it. */
function besideRun({ run, at, side, lines, level }: LabelSpot, of: string): PlacedText[] {
  const w = Math.max(...lines.map((l) => widthMm(l, WIRE_SIZE)))
  const h = thickness(lines.length, WIRE_SIZE)
  const { x, y } = from(run.start, run.along, at)
  if (level) {
    const rect = { x: side === 0 ? x - LEVEL_GAP - w : x + LEVEL_GAP, y: y - h / 2, w, h }
    return textLines({ rect, anchor: side === 0 ? 'end' : 'start', rotated: false }, lines, WIRE_SIZE, of)
  }
  const across = side === 0 ? -GAP[0] - h : GAP[1]
  const rotated = run.along.y === 1
  const rect = rotated ? { x: x + across, y: y - w / 2, w: h, h: w } : { x: x - w / 2, y: y + across, w, h }
  return textLines({ rect, anchor: 'middle', rotated }, lines, WIRE_SIZE, of)
}

interface LabelSpot {
  run: Run
  at: number
  side: 0 | 1
  lines: string[]
  /** What it has to keep from symbols, if more than any text. */
  clear?: number
  /** Level beside an upright run. */
  level?: boolean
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
 * Where a wire's label could go, best first: beside its longest run and well clear
 * of symbols, in one line or with the number on a line of its own, then close to
 * one or beside a run it shares part of, then wrapped, then longer than the run,
 * then level beside an upright one.
 */
function* labelSpots(runs: Run[], label: Label): Generator<LabelSpot> {
  const beside = function* (run: Run, lines: string[], lo: number, hi: number, clear?: number): Generator<LabelSpot> {
    const sides = run.along.y === 1 ? ([1, 0] as const) : ([0, 1] as const)
    for (const at of middles(lo, hi)) for (const side of sides) yield { run, at, side, lines, clear }
  }
  // As wide as the text alone is a label with the number above it.
  const [long, text] = [oneLine(label), label.text].map((t) => widthMm(t, WIRE_SIZE))
  const widths = [text, 34, 24, 16, 12, 8].filter((max) => max < long && max <= text)
  const wrapped = (max: number): { lines: string[]; w: number } => {
    const lines = wrapLabel(label, WIRE_SIZE, max)
    return { lines, w: Math.max(...lines.map((l) => widthMm(l, WIRE_SIZE))) }
  }
  for (const max of [Infinity, ...widths.filter((w) => w === text)]) {
    const { lines, w } = wrapped(max)
    for (const run of runs) yield* beside(run, lines, run.own[0] + w / 2, run.own[1] - w / 2, CLEAR)
  }
  for (const max of [Infinity, ...widths]) {
    const { lines, w } = wrapped(max)
    for (const run of runs) yield* beside(run, lines, Math.max(run.own[0], w / 2), Math.min(run.own[1], run.length - w / 2))
  }
  for (const max of [Infinity, ...widths])
    for (const run of runs) yield* beside(run, wrapped(max).lines, ...run.own)
  for (const max of [Infinity, ...widths]) {
    const { lines } = wrapped(max)
    const half = thickness(lines.length, WIRE_SIZE) / 2
    for (const run of runs.filter((r) => r.along.y === 1))
      for (const spot of beside(run, lines, run.own[0] + half, run.own[1] - half)) yield { ...spot, level: true }
  }
}

/** Writes the labels of the wires of one sheet. */
export class LabelWriter {
  constructor(
    private readonly all: Whole,
    private readonly scene: Scene,
    private readonly notes: Note[]
  ) {}

  /** The far end's name, then the wire's label under it, or else beside the arrow. */
  onArrow(arrow: PlacedArrow): void {
    const { stub, points, block } = arrow
    const { wire } = stub
    const of = `wire:${wire.id}`
    const label = this.all.wire.label(wire)
    const core = this.all.wire.across(wire)
    this.scene.release(arrow)
    const title = this.all.title(wire)
    const refs = [wireRef(wire)]
    if (!arrow.open) this.notes.push({ text: `The arrow of wire ${title} is on a symbol or off the sheet.`, refs })
    for (const other of arrow.under) {
      const text = `The arrows of wires ${title} and ${this.all.title(other)} lie on each other.`
      this.notes.push({ text, refs: [...refs, wireRef(other)] })
    }
    const { rect, rotated, grows } = block
    for (const max of [Infinity, widthMm(label.text, WIRE_SIZE), rotated ? rect.h : rect.w, 34]) {
      const lines = [stub.text, ...wrapLabel(label, WIRE_SIZE, max), ...(core === null ? [] : [core])]
      const more = grows ? (rotated ? rect.w : rect.h) - thickness(lines.length, WIRE_SIZE) : 0
      const at = { ...block, rect: { ...rect, x: rect.x + (rotated ? more : 0), y: rect.y + (rotated ? 0 : more) } }
      const texts = textLines(at, lines, WIRE_SIZE, of)
      if (!this.scene.freeAll(texts)) continue
      this.scene.addTexts(texts)
      return
    }
    const far = [textLine(block, 0, stub.text, WIRE_SIZE, of)]
    const fits = arrow.fits && this.scene.freeAll(far)
    this.scene.addTexts(far)
    if (!fits) this.notes.push({ text: `No room for the arrow of wire ${title}.`, refs })
    for (const text of core === null ? [label] : [label, unnumbered(core)]) this.write(wire, text, runsOf(points))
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
      const label = this.all.wire.label(wire)
      const core = this.all.wire.across(wire)
      if (core === null || !this.pair(wire, label, core, runs)) {
        const side = this.write(wire, label, runs)
        if (core !== null) this.write(wire, unnumbered(core), runs, side)
      }
    }
  }

  /** True if a label may be there. A level one also keeps its other end from the next wire: it is this one's. */
  private free({ side, level }: LabelSpot, texts: PlacedText[], distances: Distances): boolean {
    const longer = ({ box }: PlacedText): Rect => ({ ...box, x: side === 0 ? box.x - 1.2 : box.x, w: box.w + 1.2 })
    return this.scene.freeAll(texts, distances) && (!level || this.scene.freeAll(texts.map((t) => ({ ...t, box: longer(t) }))))
  }

  /** Two texts across the wire from each other. */
  private pair(wire: Wire, label: Label, core: string, runs: Run[]): boolean {
    const of = `wire:${wire.id}`
    for (const distances of [WELL_CLEAR, undefined])
      for (const spot of labelSpots(runs, label)) {
        if (spot.lines.length > 1) break
        const first = besideRun(spot, of)
        const second = besideRun({ ...spot, side: spot.side === 0 ? 1 : 0, lines: [core] }, of)
        if (!this.scene.freeAll([...first, ...second], distances ?? { toSymbols: spot.clear })) continue
        this.scene.addTexts([...first, ...second])
        return true
      }
    return false
  }

  /**
   * Writes a label in the first free place, well away from those of other wires if it can, and
   * then not on side `besides` if it can. Returns its side.
   */
  private write(wire: Wire, label: Label, runs: Run[], besides?: 0 | 1): 0 | 1 {
    const of = `wire:${wire.id}`
    let first: LabelSpot | undefined
    for (const distances of [WELL_CLEAR, undefined])
      for (const other of besides === undefined ? [false] : [true, false])
        for (const spot of labelSpots(runs, label)) {
          first ??= spot
          if (other && spot.side === besides) continue
          const lines = besideRun(spot, of)
          if (!this.free(spot, lines, distances ?? { toSymbols: spot.clear })) continue
          this.scene.addTexts(lines)
          return spot.side
        }
    this.notes.push({ text: `No room for the label ${oneLine(label)} of wire ${this.all.title(wire)}.`, refs: [wireRef(wire)] })
    if (first) this.scene.addTexts(besideRun(first, of))
    return first?.side ?? 0
  }
}
