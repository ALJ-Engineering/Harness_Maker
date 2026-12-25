import type { Rail, Vec2, Wire } from '../model/schema'
import { CELLS_X, CELLS_Y, COL_W, COLS, GRID, ROW_H, ROWS } from './grid'
import type { DrawnWire } from './layout'
import type { Blocked, RoutePin, RouteRequest } from './route'
import {
  from,
  grow,
  near,
  polyline,
  railLine,
  samePoint,
  Scene,
  span,
  STEP,
  unitStep,
  type PlacedSymbol
} from './scene'
import { thickness, widthMm, WIRE_SIZE, type Block, type PlacedText } from './texts'
import type { Whole } from './whole'

/** The ends of wires that are not one line: arrows that name the other end. */

/** An end of a wire on a sheet. */
export interface PinEnd extends RoutePin {
  cell: number // the column it is in
}

/** The end of a wire that is not one line: an arrow that names the other end. */
export interface Stub {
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

export interface PlacedArrow {
  stub: Stub
  points: Vec2[]
  /** The first line names the far end; the wire's label goes under it. */
  block: Block
  fits: boolean
}

/** Every arrow with its text, chosen before the wires are routed so that these leave them alone. */
export function placeArrows(
  all: Whole,
  stubs: Stub[],
  lines: RouteRequest[],
  symbols: PlacedSymbol[],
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
export function arrowBlocked({ stub: { at }, points, block, fits }: PlacedArrow): Blocked[] {
  const text = fits ? [grow(block.rect, 0.4)] : []
  const key = 'key' in at ? at.key : undefined
  const [start, knee, tip] = points
  if (!tip) return [{ ...span(start, knee), key }, ...text]
  // The pin's other wires may use the way to the knee, not what comes after it.
  return [{ ...span(start, knee), key }, span(from(knee, unitStep(knee, tip), 1), tip), ...text]
}
