import { describe, it, expect } from 'vitest'
import type { Vec2 } from '../model/schema'
import type { Rect } from '../print/sheet'
import { BOTTOM_RAIL_Y, CELLS_X, CELLS_Y, COL_W, ROW_H, TOP_RAIL_Y } from './grid'
import { routeSheet, type RoutePin, type RouteRequest } from './route'
import type { PinDir } from './symbols/pins'

/** The rectangle of a one-cell symbol. */
const symbol = (column: number, row: number): Rect => ({
  x: CELLS_X + column * COL_W + 5,
  y: CELLS_Y + row * ROW_H + 7.5,
  w: 30,
  h: 22.5
})

/** A pin of a symbol in that cell, `x`/`y` from the cell's corner. */
const pin = (key: string, column: number, row: number, x: number, y: number, dir: PinDir): RoutePin => ({
  key,
  x: CELLS_X + column * COL_W + x,
  y: CELLS_Y + row * ROW_H + y,
  dir
})
const top = (key: string, column: number, row: number, x = 20): RoutePin => pin(key, column, row, x, 7.5, 'up')
const bottom = (key: string, column: number, row: number, x = 20): RoutePin => pin(key, column, row, x, 30, 'down')

const wire = (wireId: string, from: RoutePin, to: RouteRequest['to']): RouteRequest => ({ wireId, from, to })

type Segment = [Vec2, Vec2]
const segments = (points: Vec2[]): Segment[] => points.slice(1).map((p, i) => [points[i], p])
const length = (points: Vec2[]): number =>
  segments(points).reduce((sum, [a, b]) => sum + Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 0)

/** The part of a segment inside a closed rectangle: null, a point or a piece. */
function inside([a, b]: Segment, r: Rect): Segment | null {
  const x0 = Math.max(Math.min(a.x, b.x), r.x)
  const x1 = Math.min(Math.max(a.x, b.x), r.x + r.w)
  const y0 = Math.max(Math.min(a.y, b.y), r.y)
  const y1 = Math.min(Math.max(a.y, b.y), r.y + r.h)
  return x0 > x1 || y0 > y1 ? null : [{ x: x0, y: y0 }, { x: x1, y: y1 }]
}

/** The points where a route touches a rectangle anywhere but at the given pins. */
const entries = (points: Vec2[], r: Rect, pins: Vec2[]): Segment[] =>
  segments(points)
    .map((s) => inside(s, r))
    .filter((s): s is Segment => s !== null)
    .filter(([a, b]) => !(a.x === b.x && a.y === b.y && pins.some((p) => p.x === a.x && p.y === a.y)))

/** Every 2.5 mm step of a route, as text. */
function steps(points: Vec2[]): string[] {
  return segments(points).flatMap(([a, b]) => {
    const n = length([a, b]) / 2.5
    const at = (i: number): string => `${a.x + ((b.x - a.x) * i) / n},${a.y + ((b.y - a.y) * i) / n}`
    return Array.from({ length: n }, (_, i) => [at(i), at(i + 1)].sort().join(' '))
  })
}

const allRightAngles = (points: Vec2[]): boolean =>
  segments(points).every(([a, b], i, all) => {
    const flat = a.y === b.y
    if (flat === (a.x === b.x)) return false
    return i === 0 || flat !== (all[i - 1][0].y === all[i - 1][1].y)
  })

describe('routeSheet', () => {
  it('goes straight down in two points', () => {
    const [a, b] = [bottom('a', 1, 0), top('b', 1, 1)]
    const { routes, failed } = routeSheet([symbol(1, 0), symbol(1, 1)], [wire('w', a, b)])
    expect(failed).toEqual([])
    expect(routes.get('w')).toEqual([
      { x: a.x, y: a.y },
      { x: b.x, y: b.y }
    ])
  })

  it('goes round a symbol in right angles, on the left when both sides are equal', () => {
    const blocked = [symbol(3, 0), symbol(3, 1), symbol(3, 2)]
    const [a, b] = [bottom('a', 3, 0), top('b', 3, 2)]
    const points = routeSheet(blocked, [wire('w', a, b)]).routes.get('w')!
    expect(allRightAngles(points)).toBe(true)
    for (const r of blocked) expect(entries(points, r, [a, b])).toEqual([])
    expect(Math.min(...points.map((p) => p.x))).toBe(CELLS_X + 3 * COL_W + 2.5)
    expect(Math.max(...points.map((p) => p.x))).toBe(a.x)
  })

  it('never runs along the border of a symbol', () => {
    // The side pin's own line is the left border of every symbol in the column.
    const blocked = [symbol(2, 0), symbol(2, 1)]
    const a = pin('a', 2, 0, 5, 20, 'left')
    const b = pin('b', 2, 1, 5, 20, 'left')
    const points = routeSheet(blocked, [wire('w', a, b)]).routes.get('w')!
    for (const r of blocked) expect(entries(points, r, [a, b])).toEqual([])
    expect(points[1].x).toBeLessThan(a.x)
  })

  it('leaves and reaches every pin in its direction', () => {
    const blocked = [symbol(1, 1), symbol(4, 1)]
    const a = top('a', 1, 1)
    const b = bottom('b', 4, 1)
    const points = routeSheet(blocked, [wire('w', a, b)]).routes.get('w')!
    expect(points[1]).toMatchObject({ x: a.x })
    expect(points[1].y).toBeLessThan(a.y)
    expect(points.at(-2)).toMatchObject({ x: b.x })
    expect(points.at(-2)!.y).toBeGreaterThan(b.y)
  })

  it('shares no edge between parallel wires', () => {
    const blocked = [symbol(1, 0), symbol(4, 1)]
    const requests = [7.5, 20, 32.5].map((x, i) => wire(`w${i}`, bottom(`a${i}`, 1, 0, x), top(`b${i}`, 4, 1, x)))
    const { routes, failed } = routeSheet(blocked, requests)
    expect(failed).toEqual([])
    const all = [...routes.values()].flatMap(steps)
    expect(new Set(all).size).toBe(all.length)
  })

  it('only ever crosses another wire straight, never at a corner', () => {
    const blocked = [0, 1, 2, 3].flatMap((c) => [symbol(c, 0), symbol(c, 1)])
    const requests = [0, 1, 2, 3].flatMap((c) =>
      [7.5, 20, 32.5].map((x) => wire(`${c}/${x}`, bottom(`a${c}/${x}`, c, 0, x), top(`b${c}/${x}`, (c + 1) % 4, 1, x)))
    )
    const { routes } = routeSheet(blocked, requests)
    expect(routes.size).toBeGreaterThan(5)
    const list = [...routes.values()]
    for (const one of list)
      for (const other of list) {
        if (one === other) continue
        // A corner or an end of one wire is nowhere on the other.
        for (const p of one)
          for (const s of segments(other)) expect(inside(s, { x: p.x, y: p.y, w: 0, h: 0 })).toBeNull()
      }
  })

  it('crosses a wire that is in the way, at a right angle', () => {
    const wall = wire('wall', pin('p', 0, 1, 20, 35, 'any'), pin('q', 3, 1, 20, 35, 'any'))
    const across = wire('across', bottom('a', 1, 1), pin('b', 1, 2, 20, 20, 'any'))
    const { routes, failed } = routeSheet([symbol(1, 1)], [wall, across])
    expect(failed).toEqual([])
    expect(routes.get('wall')).toHaveLength(2)
    expect(routes.get('across')).toHaveLength(2)
  })

  it('takes three wires from one terminal, sharing only the way out of it', () => {
    const blocked = [symbol(3, 0), symbol(1, 1), symbol(3, 1), symbol(5, 1)]
    const a = bottom('a', 3, 0)
    const requests = [1, 3, 5].map((c) => wire(`w${c}`, a, top(`b${c}`, c, 1)))
    const { routes, failed } = routeSheet(blocked, requests)
    expect(failed).toEqual([])
    const uses = new Map<string, number>()
    for (const s of [...routes.values()].flatMap(steps)) uses.set(s, (uses.get(s) ?? 0) + 1)
    const shared = [...uses].filter(([, n]) => n > 1).map(([s]) => s)
    expect(shared.length).toBeGreaterThan(0)
    // Straight out of the pin and within the gap between the two rows.
    for (const s of shared)
      for (const p of s.split(' ')) {
        const [x, y] = p.split(',').map(Number)
        expect(x).toBe(a.x)
        expect(y - a.y).toBeLessThanOrEqual(12.5)
      }
  })

  it('keeps two wires between the same two terminals apart', () => {
    const blocked = [symbol(1, 0), symbol(1, 1)]
    const requests = ['one', 'two'].map((id) => wire(id, bottom('a', 1, 0), top('b', 1, 1)))
    const { routes, failed } = routeSheet(blocked, requests)
    expect(failed).toEqual([])
    const [one, two] = [routes.get('one')!, routes.get('two')!].map((p) => new Set(steps(p)))
    expect([...one].filter((s) => !two.has(s)).length).toBeGreaterThan(0)
    expect([...two].filter((s) => !one.has(s)).length).toBeGreaterThan(0)
  })

  it('does not pass through the terminal of another wire', () => {
    const points = (requests: RouteRequest[]): Vec2[] => routeSheet([], requests).routes.get('w')!
    const w = wire('w', pin('a', 1, 0, 20, 20, 'any'), pin('b', 1, 2, 20, 20, 'any'))
    expect(points([w])).toHaveLength(2)
    const middle = pin('c', 1, 1, 20, 20, 'any')
    const detour = points([w, wire('x', middle, pin('d', 2, 1, 20, 20, 'any'))])
    for (const s of segments(detour)) expect(inside(s, { x: middle.x, y: middle.y, w: 0, h: 0 })).toBeNull()
  })

  it('leaves a junction on separate sides', () => {
    const j = pin('j', 3, 1, 20, 20, 'any')
    const requests = [1, 2, 3].map((r) => wire(`w${r}`, j, pin(`b${r}`, 6, r, 20, 20, 'any')))
    const { routes } = routeSheet([], requests)
    const first = [...routes.values()].map(([a, b]) => `${Math.sign(b.x - a.x)},${Math.sign(b.y - a.y)}`)
    expect(new Set(first).size).toBe(3)
  })

  it('lands on a rail straight, each wire at its own place', () => {
    const blocked = [symbol(1, 0), symbol(1, 1)]
    const a = top('a', 1, 0)
    const requests = [
      wire('far', a, { railY: TOP_RAIL_Y[0] }),
      wire('far too', a, { railY: TOP_RAIL_Y[0] }),
      wire('near', a, { railY: TOP_RAIL_Y[2] }),
      wire('round', bottom('b', 1, 0), { railY: BOTTOM_RAIL_Y[1] })
    ]
    const { routes, failed } = routeSheet(blocked, requests)
    expect(failed).toEqual([])
    // The nearest rail comes first, so that wire keeps the straight line.
    expect(routes.get('near')).toHaveLength(2)
    for (const r of requests) {
      const points = routes.get(r.wireId)!
      const last = points.at(-1)!
      expect(last.y).toBe((r.to as { railY: number }).railY)
      expect(points.at(-2)!.x).toBe(last.x)
      // Nothing else touches the rail there.
      for (const other of requests)
        if (other !== r)
          for (const s of segments(routes.get(other.wireId)!))
            expect(inside(s, { x: last.x, y: last.y, w: 0, h: 0 })).toBeNull()
    }
    // No wire runs along a rail.
    for (const s of [...routes.values()].flatMap(segments))
      if (s[0].y === s[1].y) expect([...TOP_RAIL_Y, ...BOTTOM_RAIL_Y]).not.toContain(s[0].y)
  })

  it('reports a pin it cannot get out of', () => {
    const a = bottom('a', 2, 1)
    const wall: Rect = { x: a.x - 10, y: a.y + 1, w: 20, h: 1 }
    const free = wire('free', bottom('c', 5, 0), top('d', 5, 1))
    const { routes, failed } = routeSheet([symbol(2, 1), wall], [wire('w', a, top('b', 4, 1)), free])
    expect(failed).toEqual(['w'])
    expect([...routes.keys()]).toEqual(['free'])
  })

  it('lets only the wires of its own terminal through a keyed rectangle', () => {
    const a = bottom('a', 2, 0)
    const line = { x: a.x, y: a.y, w: 0, h: 5, key: 'a' }
    const own = routeSheet([symbol(2, 0), line], [wire('w', a, top('b', 2, 1))])
    expect(own.routes.get('w')).toHaveLength(2)
    const other = routeSheet([symbol(2, 0), { ...line, key: 'z' }], [wire('w', a, top('b', 2, 1))])
    expect(other.failed).toEqual(['w'])
  })

  it('fails a pin outside the sheet and a wire back to its own pin', () => {
    const a = bottom('a', 9, 0)
    const out = pin('b', 10, 0, 20, 7.5, 'up')
    expect(routeSheet([], [wire('w', a, out), wire('self', a, a)]).failed).toEqual(['w', 'self'])
  })

  describe('order', () => {
    const blocked = [0, 1, 2, 3, 4, 5].flatMap((c) => [symbol(c, 0), symbol(c, 1)])
    // Straight ones, long ones, two that share a terminal, and w2/w3 equally long.
    const pairs: [string, RoutePin, RouteRequest['to']][] = [
      ['w0', bottom('a', 0, 0, 7.5), top('b', 5, 1, 32.5)],
      ['w1', bottom('c', 1, 0), top('d', 1, 1)],
      ['w2', bottom('e', 2, 0, 7.5), top('f', 3, 1, 7.5)],
      ['w3', bottom('g', 2, 0, 20), top('h', 3, 1, 20)],
      ['w4', top('i', 4, 1), { railY: TOP_RAIL_Y[0] }],
      ['w5', bottom('g', 2, 0, 20), top('k', 0, 1, 20)]
    ]
    const requests = pairs.map((p) => wire(...p))
    const byPlace = (list: RouteRequest[]): Vec2[][] => {
      const { routes } = routeSheet(blocked, list)
      return requests.map((r) => routes.get(r.wireId)!)
    }

    it('does not depend on the ids', () => {
      const expected = byPlace(requests)
      expect(expected.every(Boolean)).toBe(true)
      const names = ['zz', 'a', 'm', 'b', 'y', 'c']
      const { routes } = routeSheet(
        blocked,
        requests.map((r, i) => ({ ...r, wireId: names[i] }))
      )
      expect(names.map((n) => routes.get(n))).toEqual(expected)
    })

    it('routes straight ones first, then by distance, so only ties follow the given order', () => {
      const expected = byPlace(requests)
      // Any shuffle that keeps the equally long w2 before w3.
      const shuffled = [5, 2, 4, 3, 1, 0].map((i) => requests[i])
      expect(byPlace(shuffled)).toEqual(expected)
      const swapped = [0, 1, 3, 2, 4, 5].map((i) => requests[i])
      expect(byPlace(swapped)).not.toEqual(expected)
    })
  })
})
