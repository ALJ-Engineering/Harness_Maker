import { describe, it, expect } from 'vitest'
import type { Rail, Vec2, Wire } from '../model/schema'
import { arrowBlocked, placeArrows, type PinEnd, type PlacedArrow, type Stub } from './arrows'
import { BOTTOM_RAIL_Y, CELLS_X, COL_W, TOP_RAIL_Y } from './grid'
import { routeSheet, type RouteRequest } from './route'
import type { PinDir } from './symbols/pins'
import type { PlacedText } from './texts'

const wire = (id: string): Wire => ({
  id,
  ends: [
    { type: 'splice', spliceId: `${id}-a` },
    { type: 'splice', spliceId: `${id}-b` }
  ],
  color: { base: 'BK' },
  gauge: { value: 1.5, unit: 'mm2' }
})
const pin = (key: string, x: number, y: number, dir: PinDir): PinEnd => ({
  key,
  x,
  y,
  dir,
  cell: Math.floor((x - CELLS_X) / COL_W)
})
const arrow = (id: string, at: Stub['at'], part: Stub['part'] = 'from'): Stub => ({
  wire: wire(id),
  part,
  at,
  text: 'K1:A1 ▸ 6.2'
})
const rail = (id: string, side: Rail['side'], y: number): { rail: Rail; y: number } => ({
  rail: { id, name: id, side, spliceIds: [] },
  y
})
const words = { usual: () => 'BN 1.5 mm²', core: () => null }

const place = (
  stubs: Stub[],
  rails: { rail: Rail; y: number }[] = [],
  lines: RouteRequest[] = [],
  texts: PlacedText[] = []
) => placeArrows(words, stubs, lines, [], texts, rails)
const ids = (arrows: PlacedArrow[]): string[] => arrows.map((a) => `${a.stub.wire.id} ${a.stub.part}`)

/** Whether a line runs over the last piece of an arrow, other than from where that piece starts. */
function runsOver(line: Vec2[], points: Vec2[]): boolean {
  const [knee, tip] = [points.at(-2)!, points.at(-1)!]
  const [x0, x1] = [Math.min(knee.x, tip.x), Math.max(knee.x, tip.x)]
  const [y0, y1] = [Math.min(knee.y, tip.y), Math.max(knee.y, tip.y)]
  return line.slice(1).some((b, i) => {
    const a = line[i]
    const [left, right] = [Math.max(x0, Math.min(a.x, b.x)), Math.min(x1, Math.max(a.x, b.x))]
    const [top, bottom] = [Math.max(y0, Math.min(a.y, b.y)), Math.min(y1, Math.max(a.y, b.y))]
    if (left > right || top > bottom) return false
    return !(left === right && top === bottom && left === knee.x && top === knee.y)
  })
}

describe('placeArrows, different terminals', () => {
  it('gives the room at two terminals close together to the first wire', () => {
    const a = pin('A1:24V', 57.5, 45, 'up')
    const q = pin('Q1:1', 57.5, 47.5, 'up')
    const { arrows, dropped } = place([arrow('w1', q), arrow('w2', a)])
    expect(ids(arrows)).toEqual(['w1 from'])
    expect([...dropped]).toEqual([['w2', { at: a, touches: 'wire:w1', behind: ['w1'] }]])
  })

  it('keeps the first wire in its place when a later one has fewer ways to go', () => {
    // w1 and w2 share a terminal and may go sideways, w3 can only go straight.
    const q = pin('Q1:1', 57.5, 47.5, 'up')
    const { arrows, dropped } = place([arrow('w1', q), arrow('w2', q), arrow('w3', pin('A1:24V', 57.5, 45, 'up'))])
    expect(ids(arrows)).toEqual(['w1 from', 'w2 from'])
    expect([...dropped.keys()]).toEqual(['w3'])
    // The other way round the straight one stays and the two give way.
    const turned = place([arrow('w3', pin('A1:24V', 57.5, 45, 'up')), arrow('w1', q), arrow('w2', q)])
    expect(ids(turned.arrows)).toEqual(['w3 from'])
    expect([...turned.dropped.keys()]).toEqual(['w1', 'w2'])
  })

  it('takes both arrows of a wire away, and lets another wire have the room', () => {
    // w2 has no room beside w1. Its other end would be in the way of w3.
    const { arrows, dropped } = place([
      arrow('w1', pin('Q1:1', 57.5, 47.5, 'up')),
      arrow('w2', pin('A1:24V', 57.5, 45, 'up')),
      arrow('w2', pin('A1:0V', 217.5, 70, 'down'), 'to'),
      arrow('w3', pin('K1:2', 217.5, 72.5, 'down'))
    ])
    expect(ids(arrows)).toEqual(['w1 from', 'w3 from'])
    expect([...dropped.keys()]).toEqual(['w2'])
  })

  it('keeps the two arrows of one wire apart', () => {
    // Both terminals have another wire, so that their arrows turn to a side.
    const [a, b] = [pin('K1:1', 205, 60, 'right'), pin('K2:1', 215, 60, 'left')]
    const others = [a, b].map((p, i): RouteRequest => ({ wireId: `r${i}`, from: p, to: { railY: TOP_RAIL_Y[0] } }))
    const { arrows, dropped } = place([arrow('w1', a), arrow('w1', b, 'to')], [], others)
    expect(dropped.size).toBe(0)
    const [first, second] = arrows.map((x) => x.points.map((p) => `${p.x},${p.y}`))
    expect(first.filter((p) => second.includes(p))).toEqual([])
  })

  it('draws no wire whose own two arrows would touch', () => {
    const between = (x: number) =>
      place([arrow('w1', pin('K1:1', 205, 60, 'right')), arrow('w1', pin('K2:1', x, 60, 'left'), 'to')])
    expect(ids(between(212.5).arrows)).toEqual(['w1 from', 'w1 to'])
    expect(ids(between(210).arrows)).toEqual([])
    expect([...between(210).dropped.values()]).toMatchObject([{ touches: 'wire:w1', behind: [] }])
  })

  it('does not run over the terminal of another device', () => {
    const at = { x: 57.5, y: 45 }
    const symbol = { of: 'unit:A1:b', area: { x: 200, y: 200, w: 1, h: 1 }, pins: [{ ...at, name: 'A1:3' }] }
    const { arrows, dropped } = placeArrows(words, [arrow('w1', pin('Q1:1', 57.5, 47.5, 'up'))], [], [symbol], [], [])
    expect(arrows).toEqual([])
    expect([...dropped.values()]).toMatchObject([{ touches: 'pin:A1:3' }])
  })

  it('draws no arrow along a rail, but across one', () => {
    const [low] = [BOTTOM_RAIL_Y[1]]
    const side = pin('A1:5', 175, low, 'left')
    expect([...place([arrow('w1', side)], [rail('0 V', 'bottom', low)]).dropped]).toEqual([
      ['w1', { at: side, touches: 'rail:0 V', behind: [] }]
    ])
    expect(ids(place([arrow('w1', side)]).arrows)).toEqual(['w1 from'])
    // The arrow of a rail starts on its own and goes across the others.
    const rails = TOP_RAIL_Y.map((y, i) => rail(`L${i + 1}`, 'top', y))
    const { arrows, dropped } = place([arrow('w1', { ...rails[0], near: 57.5 })], rails)
    expect(dropped.size).toBe(0)
    expect(arrows[0].points).toEqual([
      { x: 57.5, y: TOP_RAIL_Y[0] },
      { x: 57.5, y: 40 }
    ])
  })
})

describe('placeArrows, one terminal', () => {
  it('keeps the arrows of a terminal off each other, and says which are not', () => {
    for (const dir of ['down', 'right', 'any'] as const) {
      const at = pin('K1:2', 210, 120, dir)
      for (let n = 2; n <= 24; n++) {
        const { arrows, dropped } = place(Array.from({ length: n }, (_, i) => arrow(`w${i + 1}`, at)))
        expect(dropped.size).toBe(0)
        expect(arrows).toHaveLength(n)
        for (const a of arrows)
          for (const b of arrows) {
            if (a === b || !runsOver(b.points, a.points)) continue
            expect([...a.under, ...b.under].map((w) => w.id)).toEqual(
              expect.arrayContaining([expect.stringMatching(`^(${a.stub.wire.id}|${b.stub.wire.id})$`)])
            )
          }
        // Room for four straight ones, or for six that turn to a side. After that a junction still shows every tip.
        if (n <= (dir === 'any' ? 4 : 6)) expect(arrows.flatMap((a) => a.under)).toEqual([])
        const tips = new Set(arrows.map((a) => JSON.stringify(a.points.at(-1))))
        if (n <= (dir === 'any' ? 12 : 6)) expect(tips.size).toBe(n)
      }
    }
  })

  it('goes where no other arrow of the terminal is, also when its text has less room there', () => {
    // Texts that leave free places only to the right of the junction.
    const texts = [
      { x: 221, y: 132, w: 10, h: 5 },
      { x: 210, y: 143, w: 15, h: 3 },
      { x: 222, y: 120, w: 9, h: 5 }
    ].map((box): PlacedText => ({ x: 0, y: 0, text: '', size: 1, anchor: 'start', rotated: false, of: 'unit:a:b', box }))
    const junction = pin('SP1', 230, 135, 'any')
    const { arrows } = place([arrow('w1', junction), arrow('w2', junction)], [], [], texts)
    expect(arrows.flatMap((a) => a.under)).toEqual([])
  })

  it('lets no other wire of the terminal run over an arrow', () => {
    // A junction in the middle of the sheet, with lines to all sides and one to three arrows.
    const junction = pin('SP1', 230, 135, 'any')
    const far = [
      pin('H1:1', 270, 135, 'left'),
      pin('H2:1', 190, 135, 'right'),
      pin('H3:1', 230, 172.5, 'up'),
      pin('H4:1', 310, 97.5, 'down')
    ]
    for (const arrows of [1, 2, 3])
      for (let lines = 1; lines <= far.length; lines++) {
        const requests = far.slice(0, lines).map((to, i): RouteRequest => ({ wireId: `r${i}`, from: junction, to }))
        const placed = place(Array.from({ length: arrows }, (_, i) => arrow(`w${i + 1}`, junction)), [], requests).arrows
        expect(placed).toHaveLength(arrows)
        const { routes } = routeSheet(placed.flatMap(arrowBlocked), requests)
        expect(routes.size).toBeGreaterThan(0)
        for (const route of routes.values()) for (const { points } of placed) expect(runsOver(route, points)).toBe(false)
      }
  })

  it('goes straight on where wires run on both sides, and lets the other wires turn off before that', () => {
    const at = pin('K1:2', 210, 107.5, 'down')
    const lines: RouteRequest[] = [
      { wireId: 'left', from: pin('K1:1', 207.5, 107.5, 'down'), to: { railY: BOTTOM_RAIL_Y[0] } },
      { wireId: 'right', from: pin('K1:3', 212.5, 107.5, 'down'), to: { railY: BOTTOM_RAIL_Y[0] } },
      { wireId: 'r', from: at, to: pin('H1:1', 150, 122.5, 'up') }
    ]
    const { arrows } = place([arrow('w1', at)], [], lines)
    expect(arrows[0].points.map((p) => [p.x, p.y])).toEqual([
      [210, 107.5],
      [210, 110],
      [210, 112.5]
    ])
    const { routes, failed } = routeSheet(arrows.flatMap(arrowBlocked), lines)
    expect(failed).toEqual([])
    expect(runsOver(routes.get('r')!, arrows[0].points)).toBe(false)
  })

  it('leaves the way out of a terminal to its other wires, up to where the arrow turns off', () => {
    const at = pin('K1:2', 210, 120, 'down')
    const line: RouteRequest = { wireId: 'r', from: at, to: pin('H1:1', 210, 172.5, 'up') }
    const { arrows } = place([arrow('w1', at)], [], [line])
    const { routes } = routeSheet(arrows.flatMap(arrowBlocked), [line])
    expect(routes.get('r')).toEqual([{ x: 210, y: 120 }, { x: 210, y: 172.5 }])
    expect(runsOver(routes.get('r')!, arrows[0].points)).toBe(false)
  })
})
