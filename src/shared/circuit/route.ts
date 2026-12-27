import type { Id, Vec2 } from '../model/schema'
import type { Rect } from '../print/sheet'
import { BOTTOM_RAIL_Y, CELLS_X, CELLS_Y, COL_W, COLS, GRID, ROW_H, ROWS, TOP_RAIL_Y } from './grid'
import type { PinDir } from './symbols/pins'

/**
 * Routes the wires of one sheet, one after the other, along the lines between
 * the cells and the lines through the pins. A* over (crossing of two lines,
 * direction of travel). The same requests always give the same routes.
 */

export interface RoutePin {
  key: string // same terminal = same key
  x: number
  y: number
  dir: PinDir
}

export interface RouteRequest {
  wireId: Id
  from: RoutePin
  to: RoutePin | { railY: number }
}

/** Wires keep off it and its border, except at their own pin. With `key`, that terminal's wires may pass. */
export interface Blocked extends Rect {
  key?: string
}

const BEND_MM = 10
const CROSSING_MM = 5
/** How far from their terminal two wires may still be one line: the gap between two rows. */
const SHARED_MM = 12.5

/** 0 right, 1 down, 2 left, 3 up. */
type Dir = number
const DIRS: Record<PinDir, Dir[]> = { right: [0], down: [1], left: [2], up: [3], any: [0, 1, 2, 3] }
const STEP_X = [1, 0, -1, 0]
const STEP_Y = [0, 1, 0, -1]
const back = (d: Dir): Dir => d ^ 2
const vertical = (d: Dir): boolean => (d & 1) === 1
/** The two sides of a point that a straight line uses. */
const isStraight = (arms: number): boolean => arms === 0b0101 || arms === 0b1010

/*
 * One number holds a path's cost and, below it, its tie-breaks: how far right it
 * runs, then how far down. All in grid steps, so the sums are exact.
 */
const COST = 2 ** 37
const RIGHT = 2 ** 18

/** A min-heap of states by cost, then by state. */
class Heap {
  private costs: number[] = []
  private states: number[] = []

  get size(): number {
    return this.costs.length
  }

  clear(): void {
    this.costs.length = this.states.length = 0
  }

  push(cost: number, state: number): void {
    const { costs, states } = this
    let i = costs.length
    while (i > 0) {
      const up = (i - 1) >> 1
      if (costs[up] < cost || (costs[up] === cost && states[up] <= state)) break
      costs[i] = costs[up]
      states[i] = states[up]
      i = up
    }
    costs[i] = cost
    states[i] = state
  }

  pop(): [cost: number, state: number] {
    const { costs, states } = this
    const top: [number, number] = [costs[0], states[0]]
    const cost = costs.pop()!
    const state = states.pop()!
    const n = costs.length
    if (n > 0) {
      let i = 0
      for (;;) {
        let down = 2 * i + 1
        if (down >= n) break
        const right = down + 1
        if (right < n && (costs[right] < costs[down] || (costs[right] === costs[down] && states[right] < states[down])))
          down = right
        if (cost < costs[down] || (cost === costs[down] && state <= states[down])) break
        costs[i] = costs[down]
        states[i] = states[down]
        i = down
      }
      costs[i] = cost
      states[i] = state
    }
    return top
  }
}

/** The lines at each cell boundary, up to `reach` on both sides of it. Only the `inner` last ones at the sheet's edges. */
function channelLines(start: number, step: number, count: number, reach: number, inner: number): number[] {
  const out: number[] = []
  const first = reach - (inner - 1) * GRID
  for (let i = 0; i <= count; i++)
    for (let d = -reach; d <= reach; d += GRID)
      if (!(i === 0 && d < first) && !(i === count && d > -first)) out.push(start + i * step + d)
  return out
}

const sorted = (values: Iterable<number>): number[] => [...new Set(values)].sort((a, b) => a - b)

interface Net {
  request: RouteRequest
  order: number
  pins: RoutePin[] // one, or two
  start: number // node, -1 when outside the sheet
  end: number // node of the far pin, -1 for a rail
}

export function routeSheet(blocked: Blocked[], requests: RouteRequest[]): { routes: Map<Id, Vec2[]>; failed: Id[] } {
  const pinsOf = (r: RouteRequest): RoutePin[] => ('railY' in r.to ? [r.from] : [r.from, r.to])
  const pins = requests.flatMap(pinsOf).filter(
    (p) =>
      p.x >= CELLS_X && p.x <= CELLS_X + COLS * COL_W && p.y >= TOP_RAIL_Y[0] && p.y <= BOTTOM_RAIL_Y[1]
  )
  const railYs = new Set([...TOP_RAIL_Y, ...BOTTOM_RAIL_Y])
  const xs = sorted([...channelLines(CELLS_X, COL_W, COLS, GRID, 1), ...pins.map((p) => p.x)])
  const ys = sorted([
    ...channelLines(CELLS_Y, ROW_H, ROWS, 2 * GRID, 3),
    ...pins.map((p) => p.y),
    ...requests.flatMap((r) => ('railY' in r.to ? [r.to.railY] : []))
  ])
  const nx = xs.length
  const ny = ys.length
  const nodeCount = nx * ny
  const column = new Map(xs.map((x, i) => [x, i]))
  const line = new Map(ys.map((y, i) => [y, i]))
  const nodeAt = (x: number, y: number): number => {
    const i = column.get(x)
    const j = line.get(y)
    return i === undefined || j === undefined ? -1 : j * nx + i
  }
  const nodeX = Float64Array.from({ length: nodeCount }, (_, n) => xs[n % nx])
  const nodeY = Float64Array.from({ length: nodeCount }, (_, n) => ys[(n / nx) | 0])

  /** The next crossing in a direction, -1 at the end of the line. No wire runs along a rail. */
  const next = (n: number, d: Dir): number => {
    const i = (n % nx) + STEP_X[d]
    const j = ((n / nx) | 0) + STEP_Y[d]
    if (i < 0 || i >= nx || j < 0 || j >= ny) return -1
    if (!vertical(d) && railYs.has(ys[j])) return -1
    return j * nx + i
  }
  /** An edge is named by its left or upper end. */
  const edge = (n: number, m: number): number => (Math.abs(n - m) === 1 ? 2 * Math.min(n, m) : 2 * Math.min(n, m) + 1)

  /** The rectangles on an edge that let some wires pass, and the edges where one lets none pass. */
  const rectsOn = new Map<number, Blocked[]>()
  const shut = new Uint8Array(nodeCount * 2)
  for (const r of blocked) {
    const add = (e: number, x0: number, y0: number, x1: number, y1: number): void => {
      const [w, h] = [Math.min(x1, r.x + r.w) - Math.max(x0, r.x), Math.min(y1, r.y + r.h) - Math.max(y0, r.y)]
      if (w < 0 || h < 0) return
      if (r.key === undefined && (w > 0 || h > 0)) shut[e] = 1
      else rectsOn.set(e, [...(rectsOn.get(e) ?? []), r])
    }
    // The lines from the last one before the rectangle to the last one in it.
    const range = (lines: number[], lo: number, hi: number): [number, number] => {
      const first = lines.findIndex((v) => v >= lo)
      const after = lines.findIndex((v) => v > hi)
      return [Math.max(0, (first < 0 ? lines.length : first) - 1), after < 0 ? lines.length : after]
    }
    const [i0, i1] = range(xs, r.x, r.x + r.w)
    const [j0, j1] = range(ys, r.y, r.y + r.h)
    for (let j = j0; j < j1; j++)
      for (let i = i0; i < i1; i++) {
        const n = j * nx + i
        if (i + 1 < nx) add(2 * n, xs[i], ys[j], xs[i + 1], ys[j])
        if (j + 1 < ny) add(2 * n + 1, xs[i], ys[j], xs[i], ys[j + 1])
      }
  }

  /** What terminal sits at a crossing. Two different ones in one place are nobody's. */
  const keyAt = new Map<number, string | null>()
  for (const p of pins) {
    const n = nodeAt(p.x, p.y)
    keyAt.set(n, keyAt.has(n) && keyAt.get(n) !== p.key ? null : p.key)
  }

  /** True if the rectangles allow a wire along this edge. */
  function open(n: number, m: number, net: Net): boolean {
    const e = edge(n, m)
    if (shut[e]) return false
    const rects = rectsOn.get(e)
    if (!rects) return true
    const x0 = Math.min(nodeX[n], nodeX[m])
    const x1 = Math.max(nodeX[n], nodeX[m])
    const y0 = Math.min(nodeY[n], nodeY[m])
    const y1 = Math.max(nodeY[n], nodeY[m])
    return rects.every((r) => {
      if (r.key !== undefined && net.pins.some((p) => p.key === r.key)) return true
      const [left, right] = [Math.max(x0, r.x), Math.min(x1, r.x + r.w)]
      const [top, bottom] = [Math.max(y0, r.y), Math.min(y1, r.y + r.h)]
      return left === right && top === bottom && net.pins.some((p) => p.x === left && p.y === top)
    })
  }

  /** The wires through each crossing so far, with the sides of it they use. */
  const used: ({ net: Net; arms: number }[] | undefined)[] = new Array(nodeCount)

  /** True if two wires of one terminal may be one line at a crossing: straight out of the terminal, near it. */
  function together(n: number, arms: number, net: Net, other: { net: Net; arms: number }, crowdedPin: boolean): boolean {
    const x = nodeX[n]
    const y = nodeY[n]
    if (railYs.has(y)) return false
    const both = arms & other.arms
    const common = net.pins.filter((p) => other.net.pins.some((q) => q.key === p.key))
    return common.some((p) => {
      // A terminal with one way out has no choice; a junction shares a side only when it must.
      if (p.x === x && p.y === y) return !both || p.dir !== 'any' || crowdedPin
      const [dx, dy] = [x - p.x, y - p.y]
      if ((dx !== 0 && dy !== 0) || Math.abs(dx + dy) > SHARED_MM) return false
      const way = dx > 0 ? 0 : dx < 0 ? 2 : dy > 0 ? 1 : 3
      if (!DIRS[p.dir].includes(way)) return false
      const home = 1 << back(way)
      if (!(both & home)) return false
      // Beyond this point they may only go on together if they part later.
      const on = both & ~home
      return on === 0 || (on === 1 << way && common.length === 1)
    })
  }

  /** How many wires are crossed here, or -1 if the wire would touch another one. */
  function crossings(n: number, arms: number, net: Net, crowdedPin: boolean): number {
    let count = 0
    for (const other of used[n] ?? []) {
      if (together(n, arms, net, other, crowdedPin)) continue
      const related = net.pins.some((p) => other.net.pins.some((q) => q.key === p.key))
      if (related || !isStraight(arms) || !isStraight(other.arms) || (arms & other.arms) !== 0) return -1
      count++
    }
    return count
  }

  const best = new Float64Array(nodeCount * 4)
  const from = new Int32Array(nodeCount * 4)
  const heap = new Heap()

  /** The crossings of the cheapest path, or null. */
  function search(net: Net, crowdedPin: boolean): number[] | null {
    const { to } = net.request
    const target = 'railY' in to ? null : to
    const railLine = 'railY' in to ? to.railY : 0
    const arrivals = target ? DIRS[target.dir].map(back) : [1, 3]

    /** A lower bound of what is left. */
    const ahead = (n: number, d: Dir): number => {
      const dx = target ? target.x - nodeX[n] : 0
      const dy = (target ? target.y : railLine) - nodeY[n]
      const straight = dx * STEP_X[d] >= 0 && dy * STEP_Y[d] >= 0 && (vertical(d) ? dx === 0 : dy === 0)
      let bends = 2
      for (const a of arrivals) {
        if (a === d && straight) bends = 0
        else if (vertical(a) !== vertical(d)) bends = Math.min(bends, 1)
      }
      return ((Math.abs(dx) + Math.abs(dy) + bends * BEND_MM) / GRID) * COST
    }

    best.fill(Infinity)
    heap.clear()
    /** Goes from `n` one step in direction `d`, if it can. */
    const step = (n: number, d: Dir, cost: number, state: number): void => {
      const m = next(n, d)
      if (m < 0 || !open(n, m, net)) return
      if (keyAt.has(m) && m !== net.end) return
      if (m === net.end && (keyAt.get(m) === null || !arrivals.includes(d))) return
      if (m === net.end && crossings(m, 1 << back(d), net, crowdedPin) < 0) return
      const length = (Math.abs(nodeX[m] - nodeX[n]) + Math.abs(nodeY[m] - nodeY[n])) / GRID
      const x = (nodeX[m] + nodeX[n]) / 2 / GRID
      const y = (nodeY[m] + nodeY[n]) / 2 / GRID
      const total = cost + length * (COST + x * RIGHT + y)
      const s = m * 4 + d
      if (total >= best[s]) return
      best[s] = total
      from[s] = state
      heap.push(total + ahead(m, d), s)
    }

    for (const d of DIRS[net.request.from.dir])
      if (crossings(net.start, 1 << d, net, crowdedPin) >= 0) step(net.start, d, 0, -1)

    while (heap.size > 0) {
      const [priority, s] = heap.pop()
      const n = s >> 2
      const d = s & 3
      const cost = best[s]
      if (priority > cost + ahead(n, d)) continue
      if (target ? n === net.end : nodeY[n] === railLine && vertical(d) && !used[n]) {
        const path = [n]
        for (let at = from[s]; at >= 0; at = from[at]) path.push(at >> 2)
        path.push(net.start)
        return path.reverse()
      }
      for (const way of [d, (d + 1) & 3, (d + 3) & 3]) {
        const crossed = crossings(n, (1 << back(d)) | (1 << way), net, crowdedPin)
        if (crossed < 0) continue
        const extra = (way === d ? 0 : BEND_MM) + crossed * CROSSING_MM
        step(n, way, cost + (extra / GRID) * COST, s)
      }
    }
    return null
  }

  /** The side of `n` that faces its neighbour `m`. */
  const armTo = (n: number, m: number): number =>
    m === n + 1 ? 0b0001 : m === n - 1 ? 0b0100 : m > n ? 0b0010 : 0b1000

  /** True if nothing but other wires can keep this one from being a straight line. */
  function goesStraight(net: Net): boolean {
    const { from: a, to } = net.request
    if (net.start < 0) return false
    return DIRS[a.dir].some((d) => {
      if ('railY' in to ? !vertical(d) : !DIRS[to.dir].includes(back(d))) return false
      for (let n = net.start; ; ) {
        const m = next(n, d)
        if (m < 0 || !open(n, m, net)) return false
        if ('railY' in to ? nodeY[m] === to.railY : m === net.end) return true
        if (keyAt.has(m)) return false
        n = m
      }
    })
  }

  const distance = ({ from: a, to }: RouteRequest): number =>
    'railY' in to ? Math.abs(to.railY - a.y) : Math.abs(to.x - a.x) + Math.abs(to.y - a.y)

  const nets = requests.map((request, order): Net => {
    const { from: a, to } = request
    return {
      request,
      order,
      pins: pinsOf(request),
      start: nodeAt(a.x, a.y),
      end: 'railY' in to ? -1 : nodeAt(to.x, to.y)
    }
  })
  const possible = ({ request: { to }, start, end }: Net): boolean =>
    start >= 0 && keyAt.get(start) !== null && ('railY' in to || (end >= 0 && end !== start))
  const queue = nets
    .filter(possible)
    .map((net) => ({ net, straight: goesStraight(net) ? 0 : 1, distance: distance(net.request) }))
    .sort((a, b) => a.straight - b.straight || a.distance - b.distance || a.net.order - b.net.order)

  const found = new Map<Net, Vec2[]>()
  for (const { net } of queue) {
    const path = search(net, false) ?? (net.pins.some((p) => p.dir === 'any') ? search(net, true) : null)
    if (!path) continue
    path.forEach((n, i) => {
      const arms = (i > 0 ? armTo(n, path[i - 1]) : 0) | (i + 1 < path.length ? armTo(n, path[i + 1]) : 0)
      ;(used[n] ??= []).push({ net, arms })
    })
    const corner = (n: number, i: number): boolean =>
      i === 0 || i === path.length - 1 || armTo(n, path[i - 1]) !== armTo(path[i + 1], n)
    found.set(net, path.filter(corner).map((n) => ({ x: nodeX[n], y: nodeY[n] })))
  }

  const routes = new Map<Id, Vec2[]>()
  const failed: Id[] = []
  for (const net of nets) {
    const points = found.get(net)
    if (points) routes.set(net.request.wireId, points)
    else failed.push(net.request.wireId)
  }
  return { routes, failed }
}
