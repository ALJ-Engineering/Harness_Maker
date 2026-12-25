import type { Endpoint, Id, Rail, Vec2, Wire } from '../model/schema'
import { endpointHandleId } from '../model/endpoints'
import type { Rect } from '../print/sheet'
import { arrowBlocked, placeArrows, type Dropped, type PinEnd, type PlacedArrow, type Stub } from './arrows'
import { unitName } from './edit'
import { BOTTOM_RAIL_Y, COL_W, COLS, ROWS, TOP_RAIL_Y, unitRect } from './grid'
import type { DrawnWire } from './layout'
import { routeSheet, type RouteRequest } from './route'
import { grow, near, unitOf, type PlacedSymbol } from './scene'
import { CONTACT_SYMBOLS } from './symbols/pins'
import type { PlacedText } from './texts'
import { unitTexts } from './unitTexts'
import type { ResolvedUnit, UnitPin } from './units'
import { cellCorner, endOf, railRefs, refOf, unitRef, wireRef, type Note, type Place, type Whole } from './whole'

/** The symbols of every sheet with their texts, and the wires between them as lines and arrows. */

export interface SheetWires {
  placed: { unit: ResolvedUnit; x: number; y: number; rect: Rect | null; place: Place }[]
  symbols: PlacedSymbol[]
  symbolTexts: PlacedText[]
  wires: DrawnWire[]
  arrows: PlacedArrow[]
  /** Wires without room for an arrow, and not in `wires`. */
  dropped: Map<Id, Dropped>
  notes: Note[]
}

/** Why a wire is not drawn, and the sheet where that is so. */
export interface Gone {
  sheet: number
  why: string
}

/** The name of a pin's terminal, also one the document does not have. */
const pinName = (all: Whole, unit: ResolvedUnit, { endpoint, label }: UnitPin): string =>
  endpoint ? all.name(endpoint) : `${unit.designator}:${label}`

/**
 * The wires to a place where units on top of each other have a terminal each.
 * There a wire of one would look like a wire of both, so none of them is drawn,
 * also when only one of the terminals has any.
 */
function onSharedPlaces(all: Whole): Map<Id, Gone> {
  const pins = new Map<string, { unit: ResolvedUnit; name: string }[]>()
  const spot = ({ sheet, column, row }: Place, pin: UnitPin): string => {
    const { x, y } = cellCorner(column, row)
    return `${sheet}:${x + pin.x},${y + pin.y}`
  }
  for (const [unit, place] of all.places)
    for (const pin of unit.pins) {
      const at = spot(place, pin)
      pins.set(at, [...(pins.get(at) ?? []), { unit, name: pinName(all, unit, pin) }])
    }
  const gone = new Map<Id, Gone>()
  for (const wire of all.doc.wires) {
    if (all.classes.get(wire.id) === 'not-drawn') continue
    for (const ep of wire.ends) {
      const end = endOf(all, ep)
      if (!end || 'rail' in end || gone.has(wire.id)) continue
      const { place, pin } = end
      const others = pins.get(spot(place, pin))!.filter((p) => p.unit !== place.unit)
      if (!others.length) continue
      const why = `${all.name(ep)} is in the same place as ${others.map((p) => p.name).join(' and ')}`
      gone.set(wire.id, { sheet: place.sheet, why })
    }
  }
  return gone
}

/**
 * The wires of all sheets, and those that are not drawn. A wire without a clear
 * arrow on one sheet is left out on both. The others may then have its room, so
 * its sheets are done again.
 */
export function drawWires(all: Whole): { sheets: SheetWires[]; gone: Map<Id, Gone> } {
  const gone = onSharedPlaces(all)
  const sheets = all.rails.map((_, i) => sheetWires(all, i + 1, gone))
  for (;;) {
    // One that is behind another of these may have room without it. The first of them is behind none.
    const found = new Set(sheets.flatMap((s) => [...s.dropped.keys()]))
    const before = gone.size
    sheets.forEach(({ dropped }, i) => {
      for (const [id, reason] of dropped)
        if (!gone.has(id) && !reason.behind.some((b) => found.has(b)))
          gone.set(id, { sheet: i + 1, why: whyNot(all, id, reason) })
    })
    const now = [...gone.keys()].slice(before)
    if (!now.length) break
    const again = new Set(all.doc.wires.filter((w) => now.includes(w.id)).flatMap((w) => sheetsOf(all, w)))
    for (const number of again) sheets[number - 1] = sheetWires(all, number, gone)
  }
  for (const wire of all.doc.wires) {
    const { sheet, why } = gone.get(wire.id) ?? {}
    for (const number of why === undefined ? [] : new Set(sheetsOf(all, wire))) {
      const text = `Wire ${all.title(wire)} is not drawn: ${number === sheet ? '' : `on sheet ${sheet} `}${why}.`
      sheets[number - 1].notes.push({ kind: 'not-drawn', text, refs: [wireRef(wire)] })
    }
  }
  return { sheets, gone }
}

/** The pin of a wire end on a placed unit, as seen on its sheet. */
function pinEnd(ep: Endpoint, { place, pin }: { place: Place; pin: UnitPin }): PinEnd & { sheet: number } {
  const corner = cellCorner(place.column, place.row)
  return {
    key: endpointHandleId(ep),
    x: corner.x + pin.x,
    y: corner.y + pin.y,
    dir: pin.dir,
    cell: place.column + Math.floor(pin.x / COL_W),
    sheet: place.sheet
  }
}

/** The ends of a wire that are on pins. */
const pinsOf = (all: Whole, wire: Wire): { name: string; pin: PinEnd & { sheet: number } }[] =>
  wire.ends.flatMap((ep) => {
    const end = endOf(all, ep)
    return end && 'place' in end ? [{ name: all.name(ep), pin: pinEnd(ep, end) }] : []
  })
const sheetsOf = (all: Whole, wire: Wire): number[] => pinsOf(all, wire).map((p) => p.pin.sheet)

/** The reason a wire has no arrow on a sheet, for a person who has to find it by its terminals. */
function whyNot(all: Whole, id: Id, { at, touches }: Dropped): string {
  const wire = (wireId: Id): Wire => all.doc.wires.find((w) => w.id === wireId)!
  const where = 'rail' in at ? `rail ${at.rail.name}` : pinsOf(all, wire(id)).find((p) => p.pin.key === at.key)!.name
  const [kind, what] = [touches.slice(0, touches.indexOf(':')), touches.slice(touches.indexOf(':') + 1)]
  if (kind === 'pin') return `its arrow at ${where} would touch terminal ${what}`
  if (kind === 'rail')
    return `its arrow at ${where} would touch rail ${all.doc.circuit!.rails.find((r) => r.id === what)!.name}`
  return what === id ? 'its two arrows would touch' : `its arrow at ${where} would touch wire ${all.title(wire(what))}`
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

/** The symbols and wires of one sheet, without the wires that are `gone`. */
function sheetWires(all: Whole, number: number, gone: Map<Id, Gone>): SheetWires {
  const { drawn: rails, left } = all.rails[number - 1]
  const notes: Note[] = []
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
    const refs = [unitRef(all.doc, unit)]
    if (place.column + unit.cols > COLS || place.row + unit.rows > ROWS)
      notes.push({ kind: 'conflict', text: `${name} runs off the sheet.`, refs })
    if (!rect) continue
    const { texts, fits } = unitTexts(unit, { x, y }, rect, referenceOf(all, unit))
    symbolTexts.push(...texts)
    if (!fits) notes.push({ text: `No room for the texts of ${name}.`, refs })
  }
  const symbols = placed.map(({ unit, x, y, rect }): PlacedSymbol => {
    // A point's own wires reach it; the others keep off it.
    const [p] = unit.pins
    return {
      of: unitOf(unit),
      area: rect ?? { ...grow({ x: x + p.x, y: y + p.y, w: 0, h: 0 }, 2), key: endpointHandleId(p.endpoint!) },
      pins: unit.pins.map((q) => ({
        x: x + q.x,
        y: y + q.y,
        name: pinName(all, unit, q)
      }))
    }
  })
  placed.forEach(({ unit: a }, i) => {
    for (let j = i + 1; j < placed.length; j++) {
      if (!near(symbols[i].area, symbols[j].area)) continue
      const b = placed[j].unit
      const text = `${unitName(a.designator, a.key)} and ${unitName(b.designator, b.key)} overlap.`
      notes.push({ kind: 'conflict', text, refs: [unitRef(all.doc, a), unitRef(all.doc, b)] })
    }
  })
  for (const rail of left) {
    const room = rail.side === 'top' ? `${TOP_RAIL_Y.length} rails at the top` : `${BOTTOM_RAIL_Y.length} at the bottom`
    const text = `Rail ${rail.name} has no line here: a sheet has room for ${room}. Its wires end in arrows.`
    notes.push({ text, refs: railRefs(rail) })
  }

  // ── The wires of this sheet: lines to route, and arrows
  const requests: { wire: Wire; request: RouteRequest; ends: (PinEnd | { rail: Rail })[] }[] = []
  const given: Stub[] = []
  /** What an arrow to this end says. */
  const farText = (ep: Endpoint): string => {
    const end = endOf(all, ep)!
    return `${all.name(ep)} ▸ ${'rail' in end ? end.rail.name : refOf(end.place, end.pin)}`
  }
  for (const wire of all.doc.wires) {
    const kind = all.classes.get(wire.id)
    if (kind === 'not-drawn' || kind === 'rail-link' || gone.has(wire.id)) continue
    const ends = wire.ends.map((ep) => {
      const end = endOf(all, ep)!
      return 'rail' in end ? end : pinEnd(ep, end)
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
  const order = new Map(all.doc.wires.map((w, i) => [w.id, i]))
  let arrows: PlacedArrow[] = []
  let dropped = new Map<Id, Dropped>()
  let routes = new Map<Id, Vec2[]>()
  for (;;) {
    const lines = requests.filter((r) => !failed.has(r.wire.id)).map((r) => r.request)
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
    ].sort((a, b) => order.get(a.wire.id)! - order.get(b.wire.id)!)
    ;({ arrows, dropped } = placeArrows(all.wire, stubs, lines, symbols, symbolTexts, rails))
    const result = routeSheet([...symbols.map((s) => s.area), ...arrows.flatMap(arrowBlocked)], lines)
    routes = result.routes
    if (!result.failed.length) break
    for (const id of result.failed) failed.add(id)
  }
  for (const { wire } of requests)
    if (failed.has(wire.id) && !dropped.has(wire.id))
      notes.push({ text: `No free way for wire ${all.title(wire)}, so it is drawn as two arrows.`, refs: [wireRef(wire)] })

  const wires: DrawnWire[] = [
    ...requests.flatMap(({ wire, ends }): DrawnWire[] => {
      const points = routes.get(wire.id)
      if (!points) return []
      return [{ wireId: wire.id, part: 'whole', points: 'rail' in ends[0] ? [...points].reverse() : points, arrow: false }]
    }),
    ...arrows.map(({ stub, points }): DrawnWire => ({ wireId: stub.wire.id, part: stub.part, points, arrow: true }))
  ]
  wires.sort((a, b) => order.get(a.wireId)! - order.get(b.wireId)!)
  return { placed, symbols, symbolTexts, wires, arrows, dropped, notes }
}
