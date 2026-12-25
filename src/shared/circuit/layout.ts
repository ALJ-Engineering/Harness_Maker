import type { Endpoint, HarnessDocument, Id, Rail, Vec2, Wire } from '../model/schema'
import { endpointHandleId } from '../model/endpoints'
import { allOf, cavitiesOf, either, withOwnWireIds } from '../model/sameIds'
import type { Rect } from '../print/sheet'
import { BOTTOM_RAIL_Y, CELLS_X, COL_W, COLS, TOP_RAIL_Y } from './grid'
import { LabelWriter } from './labels'
import { unclearWires } from './sameIds'
import { near, samePoint, Scene, segmentsOf, span, unitStep } from './scene'
import { drawWires, type SheetWires } from './sheetWires'
import { tableBand } from './tables'
import { flat, SMALL, textLine, thickness, widthMm, WIRE_SIZE, type Block, type PlacedText } from './texts'
import { pointTexts } from './unitTexts'
import { resolveUnits, unitTitle, type CircuitCatalog, type CircuitUnits, type ResolvedUnit } from './units'
import { endOf, railRefs, unitRef, wireRef, type Note, type Place, type Whole } from './whole'
import { wireNames, wireTitle, type WireNames } from './wireNames'
import { classifyWires, effectivePlacements, type WireClass } from './wires'

/**
 * Everything on each sheet of the PLC schematic, as data in mm: what is printed
 * inside the frame except the title strip, the column numbers and the symbols.
 * What does not fit is still there in some form, and named in `notes`. Only a
 * wire that would look joined to another terminal is left out.
 */

export type { PlacedText } from './texts'
export type { Note } from './whole'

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
  /** One without room is in `notes` in full, and its `rect` is empty. */
  links: { wireId: Id; railId: Id; from: string; to: string; label: string; rect: Rect }[]
  notes: Note[]
  /** The texts of `notes`, for the tests: nothing else reads them. */
  crowded: string[]
}

export interface CircuitResult {
  sheets: SheetLayout[]
  units: CircuitUnits
  classes: Map<Id, WireClass>
  /** What the sheets call the wires. */
  wire: WireNames
  /**
   * Wires with an end that is on no sheet, those that cannot be told from another by their ids, and those
   * `notes` give a reason for. `name` is as in `WireNames`, `reason` goes after a colon.
   */
  notDrawn: { wireId: Id; name: string; from: string; to: string; reason: string }[]
  missingSymbols: string[] // part numbers without a record
}

/** A PLC schematic and its layout, always of the same document. */
export interface CircuitDrawing {
  doc: HarnessDocument
  layout: CircuitResult
}

/** Who is told what to do: a person at the window of the app, or a command line or an agent. */
export type Reader = 'window' | 'command'

/** Null when something is placed, else what to do about it: shown, or the refusal of an export. */
export function circuitEmptyReason(doc: HarnessDocument, reader: Reader = 'window'): string | null {
  if (doc.circuit?.placements.length) return null
  const how = reader === 'window' ? 'Press Generate in Document Properties.' : 'Run the circuit-generate operation.'
  return `Nothing is placed yet. ${how}`
}

/**
 * A wire end as the schematic names it: `K1:A1`, a splice's or end mark's designator, `CBL1 shield a`. An id
 * that two things have gives both, `K1:A1 or K2:A1`.
 */
export function wireEndName(doc: HarnessDocument, ep: Endpoint): string {
  switch (ep.type) {
    case 'cavity':
      return either(cavitiesOf(doc, ep.cavityId).map((x) => `${x.connector.designator}:${x.cavity.position}`)) ?? '?'
    case 'splice':
      return either(allOf(doc, doc.splices, (s) => s.id === ep.spliceId).map((s) => s.designator)) ?? '?'
    case 'freeTerminal':
      return either(allOf(doc, doc.freeTerminals, (t) => t.id === ep.terminalId).map((t) => t.designator)) ?? '?'
    case 'shield':
      return `${either(allOf(doc, doc.cables, (c) => c.id === ep.cableId).map((c) => c.name)) ?? '?'} shield ${ep.end}`
  }
}

export function layoutCircuit(given: HarnessDocument, catalog?: CircuitCatalog): CircuitResult {
  // Every wire has an id of its own here, and those that could be taken for another are not in `doc`.
  const own = withOwnWireIds(given)
  const called = wireNames(own, catalog)
  const names = new Map<string, string>()
  const name = (ep: Endpoint): string => {
    const key = endpointHandleId(ep)
    const known = names.get(key) ?? wireEndName(own, ep)
    names.set(key, known)
    return known
  }
  const title = (w: Wire): string => {
    const [from, to] = w.ends.map(name)
    return wireTitle({ name: called.name(w), from, to })
  }
  const unclear = unclearWires(given, title)
  const doc = unclear.size ? { ...own, wires: own.wires.filter((w) => !unclear.has(w.id)) } : own

  const units = resolveUnits(own, catalog)
  const classes = classifyWires(own, units)
  for (const id of unclear.keys()) classes.set(id, 'not-drawn')
  const sheets = doc.circuit?.sheets ?? []
  const sheetNumber = new Map(sheets.map((s, i) => [s.id, i + 1]))
  const places = new Map<ResolvedUnit, Place>()
  for (const p of effectivePlacements(doc, units)) {
    const unit = units.get(p.ownerId, p.unit)!
    places.set(unit, { unit, sheet: sheetNumber.get(p.sheetId)!, column: p.column, row: p.row })
  }

  const all: Whole = {
    doc,
    units,
    classes,
    places,
    rails: sheets.map(() => ({ drawn: [], left: [] })),
    name,
    wire: called,
    title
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
  for (const wire of doc.wires) {
    if (classes.get(wire.id) === 'rail-link' && sheets.length) {
      const rails = wire.ends.map((ep) => (units.at(ep) as { rail: Rail }).rail)
      const first = landed.findIndex((ids) => rails.some((r) => ids.has(r.id)))
      const rail = rails.find((r) => landed[first]?.has(r.id)) ?? rails[0]
      links[Math.max(0, first)].push({ wire, rail })
    }
  }

  const { sheets: drawn, gone } = drawWires(all)
  const whyNot = (w: Wire): string | null => {
    const left = gone.get(w.id)
    if (left) return `on sheet ${left.sheet}, ${left.why}`
    if (classes.get(w.id) === 'not-drawn') return unclear.get(w.id) ?? noPlace(all, w)
    return classes.get(w.id) === 'rail-link' && !sheets.length ? 'there is no sheet yet' : null
  }
  return {
    sheets: sheets.map((s, i) => layoutSheet(all, i + 1, s.title ?? '', links[i], drawn[i])),
    units,
    classes,
    wire: called,
    notDrawn: own.wires.flatMap((w, i) => {
      const reason = whyNot(w)
      const [from, to] = w.ends.map(name)
      return reason === null ? [] : [{ wireId: given.wires[i].id, name: called.name(w), from, to, reason }]
    }),
    missingSymbols: [...new Set(units.missingRecords.map((m) => m.partNumber))]
  }
}

/** Why a wire is not drawn that has an end on no sheet. */
function noPlace(all: Whole, wire: Wire): string {
  const missing = new Set<string>()
  for (const ep of wire.ends) {
    const hit = all.units.at(ep)
    if (!hit) return 'one of its ends is not in the harness'
    if ('unit' in hit && !all.places.has(hit.unit)) missing.add(unitTitle(hit.unit))
  }
  return `${[...missing].join(' and ')} ${missing.size > 1 ? 'have' : 'has'} no place on a sheet`
}

function layoutSheet(
  all: Whole,
  number: number,
  title: string,
  links: { wire: Wire; rail: Rail }[],
  { placed, symbols, symbolTexts, wires, arrows, notes }: SheetWires
): SheetLayout {
  const rails = all.rails[number - 1].drawn

  // Each text in the room the ones before it leave.
  const scene = new Scene()
  for (const s of symbols) scene.addSymbol(s)
  scene.addTexts(symbolTexts)
  for (const { rail, y } of rails) scene.addRail(rail.id, y)
  for (const w of wires) scene.addLine(w.points, `wire:${w.wireId}`)
  const labels = new LabelWriter(all, scene, notes)
  for (const a of arrows) scene.keep(a, a.block.rect)
  for (const a of arrows) labels.onArrow(a)
  for (const { unit, x, y, rect } of placed) {
    if (rect) continue
    const variants = pointTexts(unit, { x: x + unit.pins[0].x, y: y + unit.pins[0].y })
    const found = variants.find((v) => scene.freeAll(v))
    if (!found)
      notes.push({ text: `No room for the name of ${unitTitle(unit)}.`, refs: [unitRef(all.doc, unit)] })
    scene.addTexts(found ?? variants[0])
  }

  const joints = railJoints(all, wires, rails)
  for (const r of rails) railTexts(all, scene, notes, { number, rails, wires, joints }, r)
  labels.onLines(wires.filter((w) => !w.arrow))

  const { tables, rows, texts } = tableBand(all, placed, links, notes)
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
    notes,
    crowded: notes.map((n) => n.text)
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

/**
 * The name of a rail, the sheets before and after, and its splices. The name of the rail is at its left end,
 * the name of an only splice with it, or else at each joint, as the names of several are.
 */
function railTexts(
  all: Whole,
  scene: Scene,
  notes: Note[],
  { number, rails, wires, joints }: { number: number; rails: { rail: Rail; y: number }[]; wires: DrawnWire[]; joints: Joint[] },
  { rail, y }: { rail: Rail; y: number }
): void {
  const of = `rail:${rail.id}`
  const [left, right] = [CELLS_X + 0.6, CELLS_X + COLS * COL_W - 0.6]
  const above = (text: string, size: number, x: number, anchor: Block['anchor']): PlacedText => {
    const [w, h] = [widthMm(text, size), thickness(1, size)]
    return textLine(flat({ x: anchor === 'end' ? x - w : x, y: y - 0.35 - h, w, h }, anchor), 0, text, size, of)
  }
  const below = (text: string, size: number, x: number, anchor: Block['anchor']): PlacedText =>
    textLine(flat({ x, y: y + 0.4, w: widthMm(text, size), h: thickness(1, size) }, anchor), 0, text, size, of)
  const note = (text: string, wire?: Wire): void => void notes.push({ text, refs: wire ? [wireRef(wire)] : railRefs(rail) })
  const free = (text: PlacedText): boolean => scene.freeAll([text])
  const along = (text: string, start: number, end: number, anchor: 'start' | 'end'): PlacedText[] => {
    const step = start < end ? 1.25 : -1.25
    const count = Math.floor((end - start) / step) + 1
    return Array.from({ length: count }, (_, i) => above(text, WIRE_SIZE, start + i * step, anchor))
  }
  const gap = 1.5
  const endOf = ({ box }: PlacedText): number => box.x + box.w
  const segments = wires.flatMap((w) => segmentsOf(w.points))
  const crossing = segments.flatMap(([a, b]) => ((a.y - y) * (b.y - y) < 0 ? [a.x] : []))
  /** Beside a wire that only crosses the rail, a name would look like that of a joint. */
  const clear = (text: PlacedText): boolean => !crossing.some((x) => x > text.box.x - gap && x < endOf(text) + gap)
  const splice = (spliceId: Id): string => all.name({ type: 'splice', spliceId })
  const splices = rail.spliceIds.map(splice)

  // At the left end a wire may be close behind the name of a rail, but not if a splice is called so too.
  const names = along(rail.name, left, right, 'start')
  const likeSplice = splices.includes(rail.name)
  let name = !likeSplice && free(names[0]) ? names[0] : names.find((t) => clear(t) && free(t))
  if (!name) {
    name = names.find(free)
    if (!name) note(`No room for the name of rail ${rail.name}.`)
    else if (likeSplice) note(`No room for the name of splice ${rail.name} of rail ${rail.name}, away from the wires that cross it.`)
    name ??= names[0]
  }
  // Beside the name they need the room between them as well.
  const texts = [name]
  // Under the lowest rail at the top are the labels of the wires: there only at the left end.
  const mayBeUnder = name === names[0] || rails.filter((r) => r.rail.side === 'top').at(-1)?.rail !== rail
  if (splices.length === 1 && !likeSplice) {
    const [only] = splices
    const beside = above(only, SMALL, endOf(name) + gap, 'start')
    const under = below(only, SMALL, name.box.x, 'start')
    const both = { ...name, box: { ...name.box, w: endOf(beside) - name.box.x } }
    if (clear(beside) && free(both)) texts.push(beside)
    else if (mayBeUnder && clear(under) && free(under)) texts.push(under)
  }
  scene.addTexts(texts)
  const nextTo = (over: boolean): number | undefined => {
    const last = texts.filter((t) => t.box.y < y === over).at(-1)
    return last && endOf(last) + gap
  }

  // A sheet reference belongs to the rail. Close to a wire it would look like that of the wire.
  const reference = (variants: PlacedText[], what: string): void => {
    const found = variants.find((t) => !segments.some(([a, b]) => near(t.box, span(a, b), gap, 0.5)) && free(t))
    if (found) scene.addTexts([found])
    else note(`No room for the sheet ${what} on rail ${rail.name}, so it is not on this sheet.`)
  }
  const on = all.rails.flatMap((r, i) => (r.drawn.some((d) => d.rail.id === rail.id) ? [i + 1] : []))
  const before = on.filter((n) => n < number).at(-1)
  const after = on.find((n) => n > number)
  if (before !== undefined) {
    const text = `◂ ${before}.${COLS - 1}`
    const [beside, ...further] = along(text, nextTo(true)!, right, 'start')
    const under = mayBeUnder ? [below(text, SMALL, nextTo(false) ?? name.box.x, 'start')] : []
    reference([beside, ...under, ...further], 'before')
  }
  if (after !== undefined) reference(along(`${after}.0 ▸`, right, left, 'end'), 'after')

  if (splices.length === 1 && (likeSplice || texts.length > 1)) return
  for (const { wire, at, rail: other, spliceId } of joints) {
    if (other !== rail) continue
    const text = splice(spliceId)
    const variants = [
      above(text, SMALL, at.x + 0.9, 'start'),
      above(text, SMALL, at.x - 0.9, 'end'),
      below(text, SMALL, at.x + 0.9, 'start'),
      below(text, SMALL, at.x - 0.9 - widthMm(text, SMALL), 'end')
    ]
    const found = variants.find((t) => clear(t) && free(t)) ?? variants.find(free)
    if (!found) note(`No room for the name of splice ${text} where wire ${all.title(wire)} meets rail ${rail.name}.`, wire)
    scene.addTexts([found ?? variants[0]])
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
