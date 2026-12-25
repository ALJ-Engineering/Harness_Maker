import type { Endpoint, HarnessDocument, Id, Rail, Vec2, Wire } from '../model/schema'
import { endpointHandleId } from '../model/endpoints'
import type { Rect } from '../print/sheet'
import { arrowBlocked, placeArrows, type PinEnd, type PlacedArrow, type Stub } from './arrows'
import { unitName } from './edit'
import { BOTTOM_RAIL_Y, CELLS_X, COL_W, COLS, ROWS, TOP_RAIL_Y, unitRect } from './grid'
import { LabelWriter } from './labels'
import { routeSheet, type RouteRequest } from './route'
import { grow, near, railLine, samePoint, Scene, segmentsOf, span, unitStep, type PlacedSymbol } from './scene'
import { CONTACT_SYMBOLS } from './symbols/pins'
import { tableBand } from './tables'
import { flat, SMALL, textLine, thickness, widthMm, WIRE_SIZE, type Block, type PlacedText } from './texts'
import { pointTexts, unitTexts } from './unitTexts'
import { resolveUnits, type CircuitCatalog, type CircuitUnits, type ResolvedUnit, type UnitPin } from './units'
import { cellCorner, endOf, refOf, type Place, type Whole } from './whole'
import { classifyWires, effectivePlacements, type WireClass } from './wires'

/**
 * Everything on each sheet of the PLC schematic, as data in mm: what is printed
 * inside the frame except the title strip, the column numbers and the symbols.
 * What does not fit is still there in some form, and named in `crowded`.
 */

export type { PlacedText } from './texts'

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
  const symbols = placed.map(({ unit, x, y, rect }): PlacedSymbol => {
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
