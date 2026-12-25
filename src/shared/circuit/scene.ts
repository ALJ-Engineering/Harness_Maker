import type { Vec2 } from '../model/schema'
import type { Rect } from '../print/sheet'
import { CELLS_X, COL_W, COLS, FRAME, SHEET, TABLE_BAND } from './grid'
import type { Blocked } from './route'
import type { PinDir } from './symbols/pins'
import type { PlacedText } from './texts'
import type { ResolvedUnit } from './units'

/** Rectangles and lines on a sheet, and the search for free room between them. */

/** True if two rectangles are closer than the gaps, or overlap. */
export const near = (a: Rect, b: Rect, gapX = 0, gapY = gapX): boolean =>
  a.x < b.x + b.w + gapX && b.x < a.x + a.w + gapX && a.y < b.y + b.h + gapY && b.y < a.y + a.h + gapY

export const span = (a: Vec2, b: Vec2): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y)
})

export const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by })
export const within = (r: Rect, area: Rect): boolean =>
  r.x >= area.x && r.y >= area.y && r.x + r.w <= area.x + area.w && r.y + r.h <= area.y + area.h
export const samePoint = (a: Vec2, b: Vec2): boolean => a.x === b.x && a.y === b.y
export const segmentsOf = (points: Vec2[]): [Vec2, Vec2][] => points.slice(1).map((p, i) => [points[i], p])
export const unitStep = (a: Vec2, b: Vec2): Vec2 => ({ x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) })

export const STEP: Record<Exclude<PinDir, 'any'>, Vec2> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  down: { x: 0, y: 1 },
  up: { x: 0, y: -1 }
}

export const from = (p: Vec2, d: Vec2, mm: number): Vec2 => ({ x: p.x + d.x * mm, y: p.y + d.y * mm })

/** The box round a line. */
export function polyline(points: Vec2[]): Rect {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  return span({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) })
}

/** Where wires, rails and their texts may be. */
const DRAWING: Rect = { x: FRAME + 0.5, y: 16, w: SHEET.wMm - 2 * FRAME - 1, h: TABLE_BAND.y - 16 }

export const railLine = (y: number): Vec2[] => [
  { x: CELLS_X, y },
  { x: CELLS_X + COLS * COL_W, y }
]

/** A placed unit and what wires and texts keep off: its rectangle, or a little room round a point. */
export interface PlacedSymbol {
  unit: ResolvedUnit
  area: Blocked
}

export const unitOf = (u: ResolvedUnit): string => `unit:${u.ownerId}:${u.key}`

/** What is on a sheet so far, for finding room. */
export class Scene {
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

  addSymbol({ unit, area }: PlacedSymbol): void {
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
