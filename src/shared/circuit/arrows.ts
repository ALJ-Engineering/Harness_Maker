import type { Id, Rail, Vec2, Wire } from '../model/schema'
import type { Rect } from '../print/sheet'
import { CELLS_X, CELLS_Y, COL_W, COLS, GRID, ROW_H, ROWS } from './grid'
import type { DrawnWire } from './layout'
import type { Blocked, RoutePin, RouteRequest } from './route'
import {
  from,
  grow,
  near,
  polyline,
  samePoint,
  Scene,
  segmentsOf,
  span,
  STEP,
  unitStep,
  type Obstacle,
  type PlacedSymbol
} from './scene'
import { thickness, widthMm, WIRE_SIZE, type Block, type PlacedText } from './texts'
import type { WireNames } from './wireNames'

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
 * that face each other. Where a line has a middle point, the pin's other wires
 * may turn off up to there.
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
  if (pin.dir === 'any') return [...straight(2 * GRID), ...bent, ...straight(GRID)]
  // From a pin with one way out the others turn off, and the arrow goes on.
  const onwards = straight(2 * GRID).map(([start, tip]) => [start, from(start, STEP[pin.dir as 'up'], GRID), tip])
  return [...bent, ...onwards, ...straight(GRID)]
}

/** The last piece of an arrow, without the point where it starts. */
function lastPiece(points: Vec2[]): Rect {
  const [knee, tip] = [points.at(-2)!, points.at(-1)!]
  return span(from(knee, unitStep(knee, tip), 1), tip)
}

/** True if one of two arrows of a terminal runs over the last piece of the other. */
const onEachOther = (a: Vec2[], b: Vec2[]): boolean =>
  segmentsOf(a).some(([p, q]) => near(span(p, q), lastPiece(b), 1e-6)) ||
  segmentsOf(b).some(([p, q]) => near(span(p, q), lastPiece(a), 1e-6))

export interface PlacedArrow {
  stub: Stub
  points: Vec2[]
  /** The first line names the far end; the wire's label goes under it. */
  block: Block
  /** False if the text has no place of its own. */
  fits: boolean
  /** False if the line is on another symbol or off the sheet. */
  open: boolean
  /** Other wires of its terminal whose arrows it lies on. */
  under: Wire[]
}

/** Why a wire has no arrow: what it would touch at one of its ends. */
export interface Dropped {
  at: Stub['at']
  touches: string // as in `Obstacle`
  /** The other wires in its way. Without one of them it may have room. */
  behind: Id[]
}

/**
 * Every arrow with its text, chosen before the wires are routed so that these
 * leave them alone. `stubs` are in document order. An arrow never touches one of
 * another terminal, not even that of its own wire: the later wire gives way, and
 * if it has no other way to go it is `dropped`, at both ends.
 */
export function placeArrows(
  words: Pick<WireNames, 'usual' | 'core'>,
  stubs: Stub[],
  lines: RouteRequest[],
  symbols: PlacedSymbol[],
  symbolTexts: PlacedText[],
  rails: { rail: Rail; y: number }[]
): { arrows: PlacedArrow[]; dropped: Map<Id, Dropped> } {
  const scene = new Scene()
  for (const s of symbols) scene.addSymbol(s)
  scene.addTexts(symbolTexts)
  for (const { rail, y } of rails) scene.addRail(rail.id, y)

  const of = (stub: Stub): string => `wire:${stub.wire.id}`
  const keyOf = (stub: Stub): string => ('key' in stub.at ? stub.at.key : of(stub))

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
      scene.addLine([pin, direct ? far : from(pin, d, 7.5)], `wire:${wireId}`, { keys, likely: true })
    }
  }
  // The least each arrow needs. It is there until the wire is dropped.
  const exits = new Map(stubs.map((s) => [s, {}]))
  for (const stub of stubs) {
    const { at } = stub
    if ('rail' in at) continue
    use(at.key)
    if (at.dir === 'any') continue
    const exit = [at, from(at, STEP[at.dir], GRID)]
    scene.addLine(exit, of(stub), { keys: [at.key], likely: true, owner: exits.get(stub) })
  }

  const block = (stub: Stub): { w: number; h: number } => ({
    w: Math.max(widthMm(stub.text, WIRE_SIZE), Math.min(14, widthMm(words.usual(stub.wire), WIRE_SIZE))),
    h: thickness(words.core(stub.wire) === null ? 2 : 3, WIRE_SIZE)
  })
  /** The first free place for the text of an arrow: if it can, one that leaves the lines between the columns open. */
  const room = (stub: Stub, points: Vec2[]): Block | undefined => {
    const { w, h } = block(stub)
    const blocks = arrowBlocks(points, w, h).filter((b) => scene.free(b.rect, of(stub), b.rotated))
    const cell = 'key' in stub.at ? stub.at.cell : Math.floor((points[0].x - CELLS_X) / COL_W)
    const left = CELLS_X + cell * COL_W
    return blocks.find((b) => b.rect.x >= left + 1 && b.rect.x + b.rect.w <= left + COL_W - 1) ?? blocks[0]
  }

  const rank = new Map([...new Set(stubs.map((s) => s.wire.id))].map((id, i) => [id, i]))
  const rankOf = (stub: Stub): number => rank.get(stub.wire.id)!
  const shapes = new Map(
    stubs.map((stub) => {
      const { at } = stub
      return [stub, 'rail' in at ? railArrows(at) : arrowShapes(at, uses.get(at.key) === 1)]
    })
  )
  /** Arrows that can only go one way are there first, and their texts come last. */
  const oneWay = ({ at }: Stub): boolean => 'key' in at && at.dir !== 'any' && uses.get(at.key) === 1

  const chosen = new Map<Stub, Vec2[]>()
  const blocks = new Map<Stub, Block | undefined>()
  const obstacles = (stub: Stub, points: Vec2[]): Obstacle[] =>
    scene.obstacles(points, keyOf(stub), 'rail' in stub.at ? stub.at.rail.id : undefined)
  const siblings = (stub: Stub): Vec2[][] =>
    stubs.filter((s) => s !== stub && chosen.has(s) && keyOf(s) === keyOf(stub)).map((s) => chosen.get(s)!)

  /** The best line that touches nothing of another terminal, or null. */
  const choose = (stub: Stub): Vec2[] | null => {
    const beside = siblings(stub)
    const boxes = beside.map(polyline)
    let best: { points: Vec2[]; marks: number } | null = null
    for (const points of shapes.get(stub)!) {
      if (obstacles(stub, points).length) continue
      // Two arrows of one pin share the way to their knee and nothing more, and one is not inside the other.
      const alone = !beside.some((o) => onEachOther(points, o))
      const apart = !boxes.some((b) => near(lastPiece(points), b, 1e-6))
      const open = scene.open(points) && !scene.inTheWay(points, keyOf(stub))
      const marks =
        (open ? 8 : 0) + (alone ? 4 : 0) + (apart ? 2 : 0) + (oneWay(stub) || room(stub, points) ? 1 : 0)
      if (marks === 15) return points
      // Where none is open the shortest is best, and it comes last.
      if (!best || marks > best.marks || (!open && marks === best.marks)) best = { points, marks }
    }
    return best && best.points
  }

  const dropped = new Map<Id, Dropped>()
  const lift = (stub: Stub): void => {
    scene.remove(stub)
    chosen.delete(stub)
    blocks.delete(stub)
  }
  const put = (stub: Stub, points: Vec2[]): void => {
    scene.addLine(points, of(stub), { keys: [keyOf(stub)], owner: stub })
    chosen.set(stub, points)
    if (!oneWay(stub)) settle(stub, points)
  }
  /** Finds the text a place, and keeps the whole block: the wire's label goes under the name. */
  const settle = (stub: Stub, points: Vec2[]): void => {
    const { w, h } = block(stub)
    const found = room(stub, points)
    blocks.set(stub, found)
    scene.keep(stub, (found ?? arrowBlocks(points, w, h)[0]).rect)
  }

  const queue = [...stubs.filter(oneWay), ...stubs.filter((s) => !oneWay(s))]
  for (let stub = queue.shift(); stub; stub = queue.shift()) {
    const { id } = stub.wire
    if (dropped.has(id)) continue
    const points = choose(stub)
    if (points) {
      put(stub, points)
      continue
    }
    // Later wires give way, and look for another place.
    const mine = rankOf(stub)
    const inWay = (s: Vec2[]): Stub[] => obstacles(stub, s).map((o) => o.owner as Stub)
    const taken = [...shapes.get(stub)!].reverse().find((s) => inWay(s).every((o) => o && rankOf(o) > mine))
    if (taken) {
      const later = new Set(inWay(taken))
      later.forEach(lift)
      put(stub, taken)
      queue.push(...later)
      continue
    }
    const firm = shapes
      .get(stub)!
      .flatMap((s) => obstacles(stub, s))
      .filter((o) => !o.owner || rankOf(o.owner as Stub) <= mine)
    const behind = new Set(firm.flatMap((o) => (o.owner && o.of !== of(stub) ? [(o.owner as Stub).wire.id] : [])))
    dropped.set(id, { at: stub.at, touches: firm[0].of, behind: [...behind] })
    for (const s of stubs)
      if (s.wire.id === id) {
        lift(s)
        scene.remove(exits.get(s)!)
      }
  }
  for (const [stub, points] of chosen) if (oneWay(stub)) settle(stub, points)

  const arrows = stubs.flatMap((stub): PlacedArrow[] => {
    const points = chosen.get(stub)
    if (!points) return []
    const { w, h } = block(stub)
    const before = stubs.filter((s) => rankOf(s) < rankOf(stub) && chosen.has(s) && keyOf(s) === keyOf(stub))
    const under = before.filter((s) => onEachOther(points, chosen.get(s)!))
    const found = blocks.get(stub)
    return [
      {
        stub,
        points,
        block: found ?? arrowBlocks(points, w, h)[0],
        fits: found !== undefined,
        open: scene.open(points),
        under: under.map((s) => s.wire)
      }
    ]
  })
  return { arrows, dropped }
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
  const [start, knee, tip] = points
  if (!tip) return [span(start, knee), ...text]
  // The pin's other wires may use the way to the knee, not what comes after it.
  return [{ ...span(start, knee), key: (at as PinEnd).key }, lastPiece(points), ...text]
}
