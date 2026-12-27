import type { Id, Vec2 } from '../model/schema'
import type { Rect } from '../print/sheet'
import { CELLS_X, COL_W, COLS, FRAME, GRID, SHEET, TABLE_BAND } from './grid'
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

const railLine = (y: number): Vec2[] => [
  { x: CELLS_X, y },
  { x: CELLS_X + COLS * COL_W, y }
]

/** What wires and texts keep off a placed unit: its rectangle, or a little room round a point. */
export interface PlacedSymbol {
  of: string // as in `PlacedText`
  area: Blocked
  pins: (Vec2 & { name: string })[]
}

export const unitOf = (u: ResolvedUnit): string => `unit:${u.ownerId}:${u.key}`

interface SceneLine {
  rect: Rect
  of: string
  /** The terminals of an arrow, whose other wires may touch it. */
  keys: string[]
  /** What it belongs to, for `remove`. */
  owner?: object
  /** A guess at a wire still to be routed, or the least an arrow needs. */
  likely: boolean
}

/** What an arrow may not touch. */
export interface Obstacle {
  of: string // `wire:<id>`, `rail:<id>` or `pin:<name>`
  owner?: object
}

/** How far a text has to be from others, where that is more than the least. */
export interface Distances {
  toSymbols?: number
  toLabels?: number
}

/** What is on a sheet so far, for finding room. */
export class Scene {
  readonly texts: PlacedText[] = []
  private readonly symbols: PlacedSymbol[] = []
  private readonly rails: { of: string; y: number }[] = []
  private lines: SceneLine[] = []
  private readonly kept = new Map<object, Rect>()

  addLine(points: Vec2[], of: string, { keys = [], owner, likely = false }: Partial<SceneLine> = {}): void {
    for (const [a, b] of segmentsOf(points)) this.lines.push({ rect: span(a, b), of, keys, owner, likely })
  }

  addRail(id: string, y: number): void {
    this.addLine(railLine(y), `rail:${id}`)
    this.rails.push({ of: `rail:${id}`, y })
  }

  /** Keeps a place free until `release` or `remove`. */
  keep(owner: object, rect: Rect): void {
    this.kept.set(owner, rect)
  }

  release(owner: object): void {
    this.kept.delete(owner)
  }

  /** Takes away what was added for an owner. */
  remove(owner: object): void {
    this.release(owner)
    this.lines = this.lines.filter((l) => l.owner !== owner)
  }

  addSymbol(symbol: PlacedSymbol): void {
    this.symbols.push(symbol)
  }

  addTexts(texts: PlacedText[]): void {
    this.texts.push(...texts)
  }

  /**
   * True if a text of `of` may be here, `toSymbols` mm from any symbol and `toLabels`
   * from the texts of other wires that read the same way. It keeps further from lines
   * beside it than from those at its ends.
   */
  free(box: Rect, of: string, rotated: boolean, { toSymbols = 0.1, toLabels = 0.15 }: Distances = {}): boolean {
    const [gapX, gapY] = rotated ? [0.8, 0.08] : [0.08, 0.8]
    const toText = (t: PlacedText): number => (t.of !== of && t.rotated === rotated && t.of.startsWith('wire:') ? toLabels : 0.15)
    return (
      within(box, DRAWING) &&
      !this.symbols.some((s) => s.of !== of && near(box, s.area, toSymbols)) &&
      !this.texts.some((t) => near(box, t.box, toText(t))) &&
      ![...this.kept.values()].some((r) => near(box, r, 0.15)) &&
      !this.lines.some((l) => (l.of === of ? near(box, l.rect, 0.15) : near(box, l.rect, gapX, gapY)))
    )
  }

  freeAll(texts: PlacedText[], distances?: Distances): boolean {
    return texts.every((t) => this.free(t.box, t.of, t.rotated, distances))
  }

  /**
   * What the line of an arrow touches that would make it look joined: arrows of
   * other terminals, those terminals, and rails but for the one it starts on.
   */
  obstacles(points: Vec2[], key: string, ownRail?: Id): Obstacle[] {
    const [start] = points
    return segmentsOf(points).flatMap(([a, b]): Obstacle[] => {
      const s = span(a, b)
      const touches = (r: Rect): boolean => near(s, r, 1e-6)
      // Straight across a rail is no contact.
      const onRail = ({ of: rail, y }: { of: string; y: number }): boolean =>
        s.y <= y &&
        y <= s.y + s.h &&
        (s.h === 0 || [a, b].some((p) => p.y === y && !(rail === `rail:${ownRail}` && samePoint(p, start))))
      return [
        ...this.lines.filter((l) => l.keys.length > 0 && !l.likely && !l.keys.includes(key) && touches(l.rect)),
        ...this.rails.filter(onRail),
        ...this.symbols.flatMap((u) =>
          u.pins
            .filter((p) => !samePoint(p, start) && touches({ x: p.x, y: p.y, w: 0, h: 0 }))
            .map((p) => ({ of: `pin:${p.name}` }))
        )
      ]
    })
  }

  /** True if the line of an arrow is on the sheet and on no symbol but at its start. */
  open(points: Vec2[]): boolean {
    return segmentsOf(points).every(([a, b]) => {
      const s = span(a, b)
      const leaves = samePoint(a, points[0]) ? span(from(a, unitStep(a, b), GRID), b) : null
      return (
        within(s, DRAWING) &&
        !this.symbols.some(({ area }) => near(s, area, 1e-6) && !(leaves && !near(leaves, area, 1e-6)))
      )
    })
  }

  /** True if the line of an arrow is where a wire of another terminal will likely be. */
  inTheWay(points: Vec2[], key: string): boolean {
    return segmentsOf(points).some(([a, b]) =>
      this.lines.some((l) => l.likely && !l.keys.includes(key) && near(span(a, b), l.rect, 1e-6))
    )
  }
}
