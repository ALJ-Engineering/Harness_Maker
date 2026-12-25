import { describe, it, expect } from 'vitest'
import { describeEndpoint } from '../model/describe'
import type { HarnessDocument, Label, Vec2, Wire, WireColor } from '../model/schema'
import { computeCutList } from '../export/bom'
import { emptyDocument } from '../model/document'
import { pruneCircuitLayout } from '../model/circuitLayout'
import { parseDocumentWithNotes, serializeDocument } from '../model/serialize'
import type { Rect } from '../print/sheet'
import { wiringTable } from '../print/tableData'
import { LibraryCatalog } from '../parts/catalog'
import { newLibraryPart, refOf, type LibraryCircuit } from '../parts/librarySchema'
import type { Finding } from '../drc/types'
import { planPlace, planUnplace, type CircuitEdit } from './edit'
import { circuitFindings } from './findings'
import { circuitFixture } from './fixture'
import { planGenerate } from './generate'
import { BOTTOM_RAIL_Y, CELLS_X, CELLS_Y, COL_W, COLS, FRAME, ROW_H, SHEET, TABLE_BAND, TOP_RAIL_Y } from './grid'
import {
  circuitEmptyReason,
  layoutCircuit,
  wireEndName,
  type CircuitResult,
  type DrawnWire,
  type PlacedText,
  type SheetLayout
} from './layout'
import { resolveUnits } from './units'

// ─────────────────────────────── documents ──────────────────────────────

function run(doc: HarnessDocument, edit: CircuitEdit): HarnessDocument {
  if ('error' in edit) throw new Error(edit.error)
  const next = structuredClone(doc)
  edit.apply?.(next)
  pruneCircuitLayout(next)
  return next
}

/** The fixture with its generated layout. Sheet ids are fixed, so two are equal. */
function generated(): { doc: HarnessDocument; catalog: LibraryCatalog } {
  const { doc, catalog } = circuitFixture()
  const out = run(doc, planGenerate(doc, resolveUnits(doc, catalog)))
  const number = new Map(out.circuit!.sheets.map((s, i) => [s.id, `sheet-${i + 1}`]))
  for (const s of out.circuit!.sheets) s.id = number.get(s.id)!
  for (const p of out.circuit!.placements) p.sheetId = number.get(p.sheetId)!
  return { doc: out, catalog }
}

const move = (doc: HarnessDocument, catalog: LibraryCatalog, unit: string, cell: [number, number, number]) => {
  const [designator, key] = unit.split('.')
  const ownerId = doc.connectors.find((c) => c.designator === designator)!.id
  const [sheet, column, row] = cell
  return run(doc, planPlace(doc, resolveUnits(doc, catalog), { ownerId, unit: key, sheet, column, row }))
}

type Units = LibraryCircuit['units']
interface Device {
  name: string
  positions: string
  units: Units
  /** `[unit, column, row]` on sheet 1, or `[unit, column, row, sheet]`. */
  at: [string, number, number, number?][]
}

/** A small document: devices, rails and wires, `a:1` a terminal and `XP` a splice. */
function machine(
  devices: Device[],
  wires: [string, string][],
  rails: [name: string, side: 'top' | 'bottom', splices: string][] = []
): { doc: HarnessDocument; catalog: LibraryCatalog } {
  const parts = devices.map(({ name, positions, units }) => {
    const part = newLibraryPart('connector', `EX-${name}`)
    part.connector = { cavities: positions.split(' ').map((position) => ({ position })), circuit: { units } }
    return part
  })
  const doc = emptyDocument()
  doc.drawing.type = 'circuit'
  doc.connectors = devices.map(({ name, positions }, i) => ({
    id: `conn-${name}`,
    designator: name,
    housing: refOf(parts[i]),
    cavities: positions.split(' ').map((position) => ({ id: `${name}:${position}`, position, status: 'populated' }))
  }))
  const inRail = rails.flatMap(([, , splices]) => splices.split(' '))
  const loose = wires.flat().filter((end) => !end.includes(':'))
  doc.splices = [...new Set([...inRail, ...loose])].map((designator) => ({ id: designator, designator, kind: 'clip' }))
  doc.wires = wires.map(([a, b], i) => ({
    id: `w${i + 1}`,
    ends: [a, b].map((end) =>
      end.includes(':') ? { type: 'cavity', cavityId: end } : { type: 'splice', spliceId: end }
    ) as HarnessDocument['wires'][number]['ends'],
    color: { base: 'BK' },
    gauge: { value: 1.5, unit: 'mm2' }
  }))
  const count = Math.max(1, ...devices.flatMap((d) => d.at.map(([, , , sheet]) => sheet ?? 1)))
  doc.circuit = {
    rails: rails.map(([name, side, splices], i) => ({ id: `rail-${i + 1}`, name, side, spliceIds: splices.split(' ') })),
    sheets: Array.from({ length: count }, (_, i) => ({ id: `sheet-${i + 1}` })),
    placements: devices.flatMap(({ name, at }) =>
      at.map(([unit, column, row, sheet = 1]) => ({
        ownerId: `conn-${name}`,
        unit,
        sheetId: `sheet-${sheet}`,
        column,
        row
      }))
    )
  }
  return { doc, catalog: new LibraryCatalog(parts) }
}

const twoPole = (key: string, symbol: 'coil' | 'no' | 'lamp', a: string, b: string): Units[number] => ({
  key,
  symbol,
  pins: { '1': a, '2': b }
})
const lamp = (name: string, column: number, row: number, sheet = 1): Device => ({
  name,
  positions: '1 2',
  units: [twoPole('u', 'lamp', '1', '2')],
  at: [['u', column, row, sheet]]
})

// ─────────────────────────────── geometry ───────────────────────────────

type Segment = [Vec2, Vec2]
const segments = (points: Vec2[]): Segment[] => points.slice(1).map((p, i) => [points[i], p])
const same = (a: Vec2, b: Vec2): boolean => a.x === b.x && a.y === b.y

/** The part of a segment inside a closed rectangle: null, a point or a piece. */
function inside([a, b]: Segment, r: Rect): Segment | null {
  const x0 = Math.max(Math.min(a.x, b.x), r.x)
  const x1 = Math.min(Math.max(a.x, b.x), r.x + r.w)
  const y0 = Math.max(Math.min(a.y, b.y), r.y)
  const y1 = Math.min(Math.max(a.y, b.y), r.y + r.h)
  return x0 > x1 || y0 > y1 ? null : [{ x: x0, y: y0 }, { x: x1, y: y1 }]
}
const overlap = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Everywhere a wire touches a symbol other than with its end on one of that symbol's pins. */
function intrusions(sheet: SheetLayout): string[] {
  return sheet.wires.flatMap((w) =>
    sheet.units.flatMap(({ unit, x, y, rect }) => {
      if (!rect) return []
      const pins = unit.pins.map((p) => ({ x: x + p.x, y: y + p.y }))
      const ends = [w.points[0], w.points.at(-1)!].filter((e) => pins.some((p) => same(p, e)))
      return segments(w.points)
        .map((s) => inside(s, rect))
        .filter((s) => s !== null && !(same(...s) && ends.some((e) => same(e, s[0]))))
        .map(() => `${w.wireId} in ${unit.designator}.${unit.key}`)
    })
  )
}

/** Every text that is not clear of another text, a wire, a rail or a symbol. */
function collisions(sheet: SheetLayout): string[] {
  const { texts } = sheet
  const out: string[] = []
  texts.forEach((t, i) => {
    const name = (o: PlacedText): string => `${o.text} (${o.of})`
    for (const o of texts.slice(i + 1)) if (overlap(t.box, o.box)) out.push(`${name(t)} on ${name(o)}`)
    for (const w of sheet.wires)
      if (segments(w.points).some((s) => inside(s, t.box))) out.push(`${name(t)} on wire ${w.wireId}`)
    for (const { rail, y } of sheet.rails)
      if (inside([{ x: CELLS_X, y }, { x: CELLS_X + COLS * COL_W, y }], t.box)) out.push(`${name(t)} on rail ${rail.name}`)
    for (const { unit, rect } of sheet.units)
      if (rect && t.of !== `unit:${unit.ownerId}:${unit.key}` && overlap(t.box, rect))
        out.push(`${name(t)} on ${unit.designator}.${unit.key}`)
    const { x, y, w, h } = t.box
    if (x < FRAME || y < FRAME || x + w > SHEET.wMm - FRAME || y + h > TABLE_BAND.y + TABLE_BAND.h)
      out.push(`${name(t)} off the sheet`)
  })
  return out
}

/** Every label beside a whole wire with a symbol closer than this above or below its letters. */
function tight(sheet: SheetLayout, mm: number): string[] {
  const whole = new Set(sheet.wires.filter((w) => w.part === 'whole').map((w) => `wire:${w.wireId}`))
  return sheet.texts
    .filter((t) => whole.has(t.of))
    .flatMap((t) => {
      const { x, y, w, h } = t.box
      const room = t.rotated ? { x: x - mm, y, w: w + 2 * mm, h } : { x, y: y - mm, w, h: h + 2 * mm }
      return sheet.units
        .filter(({ rect }) => rect && overlap(room, rect))
        .map(({ unit }) => `${t.text} (${t.of}) at ${unit.designator}.${unit.key}`)
    })
}

/**
 * The places where the drawing shows a join: a rail, or a point three or more
 * lines leave. Two wires that touch there must have a terminal in common.
 */
function joins(sheet: SheetLayout, doc: HarnessDocument): { dots: string[]; wrong: string[] } {
  const terminals = new Map(doc.wires.map((w) => [w.id, w.ends.map((e) => JSON.stringify(e))]))
  const related = (a: DrawnWire, b: DrawnWire): boolean =>
    a.wireId === b.wireId || terminals.get(a.wireId)!.some((t) => terminals.get(b.wireId)!.includes(t))
  const dots = new Set<string>()
  const wrong: string[] = []
  const corners = sheet.wires.flatMap((w) => w.points)
  for (const p of corners) {
    const at = sheet.wires.flatMap((w) => {
      const sides = new Set<string>()
      for (const [a, b] of segments(w.points)) {
        if (!inside([a, b], { ...p, w: 0, h: 0 })) continue
        for (const q of [a, b]) if (!same(p, q)) sides.add(`${Math.sign(q.x - p.x)},${Math.sign(q.y - p.y)}`)
      }
      return sides.size ? [{ w, sides }] : []
    })
    const rail = sheet.rails.some((r) => r.y === p.y)
    const sides = new Set(at.flatMap((a) => [...a.sides]))
    if (rail || sides.size > 2) dots.add(`${p.x},${p.y}`)
    for (const a of at)
      for (const b of at) if (a !== b && (rail || !related(a.w, b.w))) wrong.push(`${a.w.wireId} touches ${b.w.wireId}`)
  }
  return { dots: [...dots].sort(), wrong }
}

/**
 * Everywhere two lines without a common terminal touch other than by crossing at
 * a right angle. An arrow belongs to the terminal it is at, not to the one it
 * names, so the two arrows of one wire may not touch either.
 */
function contacts(sheet: SheetLayout, doc: HarnessDocument): string[] {
  const ends = new Map(doc.wires.map((w) => [w.id, w.ends.map((e) => JSON.stringify(e))]))
  const terminals = ({ wireId, part }: DrawnWire): string[] => {
    const [a, b] = ends.get(wireId)!
    return part === 'whole' ? [a, b] : part === 'from' ? [a] : [b]
  }
  const within = (p: Vec2, [a, b]: Segment): boolean => !same(p, a) && !same(p, b)
  const level = ([a, b]: Segment): boolean => a.y === b.y
  return sheet.wires.flatMap((v, i) =>
    sheet.wires.slice(i + 1).flatMap((w) => {
      if (terminals(v).some((t) => terminals(w).includes(t))) return []
      return segments(v.points).flatMap((s) =>
        segments(w.points).flatMap((t) => {
          const [a, b] = [span(s), span(t)]
          const both = inside(s, b)
          if (!both || !overlapOrTouch(a, b)) return []
          const crossing = same(...both) && level(s) !== level(t) && within(both[0], s) && within(both[0], t)
          return crossing ? [] : [`${v.wireId} ${v.part} touches ${w.wireId} ${w.part} at ${both[0].x},${both[0].y}`]
        })
      )
    })
  )
}
const span = ([a, b]: Segment): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y)
})
const overlapOrTouch = (a: Rect, b: Rect): boolean =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h

/** Every wire that touches a rail other than by crossing it, or by ending on its own. */
function onRails(sheet: SheetLayout, doc: HarnessDocument): string[] {
  return sheet.wires.flatMap((w) => {
    const splices = doc.wires.find((d) => d.id === w.wireId)!.ends.map((e) => (e.type === 'splice' ? e.spliceId : ''))
    const ends = w.arrow ? [w.points[0]] : [w.points[0], w.points.at(-1)!]
    return sheet.rails.flatMap(({ rail, y }) => {
      const own = rail.spliceIds.some((id) => splices.includes(id))
      return segments(w.points)
        .filter(([a, b]) => Math.min(a.y, b.y) <= y && Math.max(a.y, b.y) >= y)
        .filter(([a, b]) => a.y === b.y || [a, b].some((p) => p.y === y && !(own && ends.some((e) => same(e, p)))))
        .map(() => `${w.wireId} ${w.part} on rail ${rail.name}`)
    })
  })
}

/** Every arrow whose last piece another wire runs over, unless `crowded` names it. */
function hidden(sheet: SheetLayout, doc: HarnessDocument): string[] {
  return sheet.wires
    .filter((w) => w.arrow)
    .flatMap((w) => {
      const [knee, tip] = [w.points.at(-2)!, w.points.at(-1)!]
      const over = sheet.wires.filter(
        (o) => o !== w && segments(o.points).some((s) => {
          const part = inside(s, span([knee, tip]))
          return part && !(same(...part) && same(part[0], knee))
        })
      )
      const title = doc.wires.find((d) => d.id === w.wireId)!.ends.map((e) => wireEndName(doc, e)).join(' – ')
      return over.length && !sheet.crowded.some((c) => c.includes(title)) ? [`${title} under ${over[0].wireId}`] : []
    })
}

/**
 * What is wrong with the names on the rails of a sheet. The name of a rail is at its left end, or behind what
 * is in its way there. The name of an only splice is with it, or else at every joint, as the names of several
 * are. A sheet reference has no wire near it. A text next to a wire that only crosses the rail could be read
 * as the name of a joint. A note may say that there was no room.
 */
function strayNames(sheet: SheetLayout, doc: HarnessDocument): string[] {
  const nameOf = (id: string): string => doc.splices.find((s) => s.id === id)!.designator
  return sheet.rails.flatMap(({ rail, y }) => {
    const out: string[] = []
    const [name, ...rest] = sheet.texts.filter((t) => t.of === `rail:${rail.id}`)
    const right = ({ box }: PlacedText): number => box.x + box.w
    const wiresAt = (crosses: boolean, from: number, to: number): boolean =>
      sheet.wires.flatMap((w) => segments(w.points)).some(([a, b]) => {
        const side = (a.y - y) * (b.y - y)
        return a.x === b.x && (crosses ? side < 0 : side <= 0) && a.x > from && a.x < to
      })
    // The name of a joint is 0.9 mm from its wire.
    const atCrossing = (t: PlacedText): boolean => wiresAt(true, t.box.x - 1.2, right(t) + 1.2)

    const first = { ...name.box, x: CELLS_X + 0.6 }
    const taken = sheet.texts.some((t) => t !== name && t.of !== name.of && overlap({ ...first, w: first.w + 0.2 }, t.box))
    const called = rail.spliceIds.map(nameOf)
    const needs = first.x + first.w + (called.includes(rail.name) ? 1.6 : 0.1)
    if (name.text !== rail.name) out.push(`${rail.name} is not named`)
    if (name.box.x > first.x + 0.01 && !taken && !wiresAt(false, CELLS_X, needs)) out.push(`${rail.name} is not at the left end`)
    const noted = sheet.crowded.some((c) => c.includes(`splice ${rail.name} of rail ${rail.name}`))
    if (called.includes(rail.name) && atCrossing(name) && !noted) out.push(`${rail.name} is at a wire that crosses`)

    const joints = sheet.wires.flatMap((w) => {
      const wire = doc.wires.find((d) => d.id === w.wireId)!
      return wire.ends.flatMap((ep, i) => {
        if (ep.type !== 'splice' || !rail.spliceIds.includes(ep.spliceId) || (w.arrow && w.part !== (i ? 'to' : 'from'))) return []
        return [{ wire, text: nameOf(ep.spliceId), x: (w.arrow || i === 0 ? w.points[0] : w.points.at(-1)!).x }]
      })
    })
    const isAt = (t: PlacedText, x: number): boolean => [t.box.x - x, x - right(t)].some((d) => Math.abs(d - 0.9) < 0.01)
    const withName = called.length === 1 && called[0] !== rail.name ? rest.find((t) => t.text === called[0] && !joints.some((j) => isAt(t, j.x))) : undefined
    if (withName) {
      if (atCrossing(withName)) out.push(`${withName.text} is at a wire that crosses`)
      if (withName.box.y > y) {
        if (withName.box.x !== name.box.x) out.push(`${withName.text} is not under ${rail.name}`)
      } else {
        if (wiresAt(false, name.box.x, withName.box.x)) out.push(`a wire is between ${rail.name} and ${withName.text}`)
        if (withName.box.x < right(name) + 0.5 || withName.box.x > right(name) + 4) out.push(`${withName.text} is far from ${rail.name}`)
      }
    } else if (called.length > 1 || called[0] !== rail.name)
      for (const { wire, text, x } of joints) {
        const title = wire.ends.map((e) => wireEndName(doc, e)).join(' – ')
        const said = sheet.crowded.some((c) => c.startsWith(`No room for the name of splice ${text} where wire `) && c.includes(` ${title} meets `))
        if (!said && !rest.some((t) => t.text === text && isAt(t, x))) out.push(`${text} is missing at ${title}`)
      }

    for (const t of rest.filter((r) => /[◂▸]/.test(r.text)))
      if (wiresAt(false, t.box.x - 1.4, right(t) + 1.4)) out.push(`${t.text} of ${rail.name} is at a wire`)
    return out
  })
}

/** Texts of two wires in one direction that are so close that they read as one. */
function closeLabels(sheet: SheetLayout): string[] {
  const texts = sheet.texts.filter((t) => t.of.startsWith('wire:'))
  return texts.flatMap((a, i) =>
    texts
      .slice(i + 1)
      .filter((b) => a.of !== b.of && a.rotated === b.rotated)
      .filter((b) => overlap({ x: a.box.x - 1.2, y: a.box.y - 1.2, w: a.box.w + 2.4, h: a.box.h + 2.4 }, b.box))
      .map((b) => `${a.text} (${a.of}) and ${b.text} (${b.of})`)
  )
}

/** The text that names the far end of each arrow, if it is on a wire and the note for that is missing. */
function silentArrows(sheet: SheetLayout, doc: HarnessDocument): string[] {
  return sheet.texts
    .filter((t) => t.of.startsWith('wire:') && t.text.includes('▸'))
    .filter((t) => sheet.wires.some((w) => segments(w.points).some((s) => inside(s, t.box))))
    .map((t) => doc.wires.find((w) => `wire:${w.id}` === t.of)!.ends.map((e) => wireEndName(doc, e)).join(' – '))
    .filter((title) => !sheet.crowded.some((c) => c.startsWith('No room for the arrow of wire ') && c.endsWith(` ${title}.`)))
}

/** Every text of a wire on the text of another, on a wire or on a symbol, that no note is about. */
function silent(sheet: SheetLayout): string[] {
  const noted = new Set(sheet.notes.flatMap((n) => n.refs.map((r) => `wire:${r.id}`)))
  const texts = sheet.texts.filter((t) => t.of.startsWith('wire:') && !noted.has(t.of))
  return texts.flatMap((t) => [
    ...texts.filter((o) => o !== t && overlap(t.box, o.box)).map((o) => `${t.text} (${t.of}) on ${o.text}`),
    ...sheet.wires.filter((w) => segments(w.points).some((s) => inside(s, t.box))).map((w) => `${t.text} (${t.of}) on ${w.wireId}`),
    ...sheet.units.filter(({ rect }) => rect && overlap(t.box, rect)).map(({ unit }) => `${t.text} (${t.of}) on ${unit.designator}`)
  ])
}

const dotsOf = (sheet: SheetLayout): string[] => sheet.dots.map((d) => `${d.x},${d.y}`).sort()

/** The names of the terminals in each place where several units have one, and the place. */
function sharedPlaces(sheet: SheetLayout, doc: HarnessDocument): { at: Vec2; names: string[] }[] {
  const places = new Map<string, { at: Vec2; names: string[] }>()
  for (const { unit, x, y } of sheet.units)
    for (const pin of unit.pins) {
      const at = { x: x + pin.x, y: y + pin.y }
      const place = places.get(JSON.stringify(at)) ?? { at, names: [] }
      place.names.push(pin.endpoint ? wireEndName(doc, pin.endpoint) : `${unit.designator}:${pin.label}`)
      places.set(JSON.stringify(at), place)
    }
  return [...places.values()].filter((p) => p.names.length > 1)
}

/** The wires with an end in such a place. */
function toSharedPlaces(result: CircuitResult, doc: HarnessDocument): string[] {
  const names = result.sheets.flatMap((s) => sharedPlaces(s, doc)).flatMap((p) => p.names)
  return doc.wires.filter((w) => w.ends.some((e) => names.includes(wireEndName(doc, e)))).map((w) => w.id)
}

/** Everything a sheet must keep to, however full it is and also where units overlap. */
function expectTrue(result: CircuitResult, doc: HarnessDocument): void {
  for (const sheet of result.sheets) {
    expect(contacts(sheet, doc)).toEqual([])
    expect(onRails(sheet, doc)).toEqual([])
    expect(hidden(sheet, doc)).toEqual([])
    expect(strayNames(sheet, doc)).toEqual([])
    expect(silent(sheet)).toEqual([])
    expect(silentArrows(sheet, doc)).toEqual([])
    // A value and its unit are one word.
    expect(sheet.texts.map((t) => t.text).filter((t) => /^(mm²|AWG)/.test(t))).toEqual([])
    const { dots, wrong } = joins(sheet, doc)
    expect(wrong).toEqual([])
    expect(dotsOf(sheet)).toEqual(dots)
    // Nothing is drawn to a place that two terminals share, nor over it.
    for (const { at, names } of sharedPlaces(sheet, doc)) {
      const there = sheet.wires.filter((w) => segments(w.points).some((s) => inside(s, { ...at, w: 0, h: 0 })))
      expect(there.map((w) => `${w.wireId} at ${names.join(' and ')}`)).toEqual([])
    }
    // What the sheet says is about the things it names.
    expect(sheet.crowded).toEqual(sheet.notes.map((n) => n.text))
    for (const { text, refs } of sheet.notes) {
      expect(refs.length).toBeGreaterThan(0)
      for (const { kind, id } of refs) {
        const wire = doc.wires.find((w) => kind === 'wire' && w.id === id)
        if (wire) expect(text).toContain(wire.ends.map((e) => wireEndName(doc, e)).join(' – '))
        if (kind === 'connector') expect(text).toContain(doc.connectors.find((c) => c.id === id)!.designator)
      }
    }
    // An arrow with its tip on a unit is named.
    for (const { wireId, points, arrow } of sheet.wires) {
      const tip = { ...points.at(-1)!, w: 0, h: 0 }
      if (!arrow || !sheet.units.some(({ rect }) => rect && inside([tip, tip], rect))) continue
      const title = doc.wires.find((w) => w.id === wireId)!.ends.map((e) => wireEndName(doc, e)).join(' – ')
      expect(sheet.crowded.some((c) => c.startsWith('The arrow of wire ') && c.endsWith(` ${title} is on a symbol or off the sheet.`))).toBe(true)
    }
  }
  expectEveryWireOnce(result, doc)
  expect(result.notDrawn.map((n) => n.wireId)).toEqual(expect.arrayContaining(toSharedPlaces(result, doc)))
  // A wire with both ends on the sheets is only left out for a reason.
  for (const { wireId } of result.notDrawn)
    if (result.classes.get(wireId) !== 'not-drawn') {
      const title = doc.wires.find((w) => w.id === wireId)!.ends.map((e) => wireEndName(doc, e)).join(' – ')
      expect(crowded(result).filter((c) => c.startsWith('Wire ') && c.includes(` ${title} is not drawn: `)).length).toBeGreaterThan(0)
    }
}

/** The same where no units overlap: then no wire is on a symbol either. */
function expectSound(result: CircuitResult, doc: HarnessDocument): void {
  expect(result.sheets.flatMap(intrusions)).toEqual([])
  expectTrue(result, doc)
}

/** How each wire appears: `whole`, `from+to`, `link` or `not drawn`. */
function appearances(result: CircuitResult): Map<string, string> {
  const parts = new Map<string, string[]>()
  const add = (id: string, part: string): void => void parts.set(id, [...(parts.get(id) ?? []), part])
  for (const s of result.sheets) {
    for (const w of s.wires) add(w.wireId, w.part)
    for (const l of s.links) add(l.wireId, 'link')
  }
  for (const n of result.notDrawn) add(n.wireId, 'not drawn')
  return new Map([...parts].map(([id, list]) => [id, list.sort().join('+')]))
}

function expectEveryWireOnce(result: CircuitResult, doc: HarnessDocument): void {
  const seen = appearances(result)
  expect([...seen.keys()].sort()).toEqual(doc.wires.map((w) => w.id).sort())
  for (const how of seen.values()) expect(['whole', 'from+to', 'link', 'not drawn']).toContain(how)
}

// ──────────────────────────────── reading ───────────────────────────────

const textsOf = (sheet: SheetLayout, of: string): string[] => sheet.texts.filter((t) => t.of === of).map((t) => t.text)
const crowded = (result: CircuitResult): string[] => result.sheets.flatMap((s) => s.crowded)
const wireId = (doc: HarnessDocument, a: string, b: string): string =>
  doc.wires.find((w) => w.ends.map((e) => wireEndName(doc, e)).join() === [a, b].join())!.id
const pinAt = (sheet: SheetLayout, terminal: string): Vec2 => {
  const [designator, label] = terminal.split(':')
  for (const { unit, x, y } of sheet.units)
    for (const p of unit.pins) if (unit.designator === designator && p.label === label) return { x: x + p.x, y: y + p.y }
  throw new Error(`no ${terminal}`)
}

describe('layoutCircuit on the generated fixture', () => {
  const { doc, catalog } = generated()
  const result = layoutCircuit(doc, catalog)
  const [supply, inputs, outputs, other] = result.sheets

  it('draws every wire once', () => {
    expect(result.notDrawn).toEqual([])
    expect(result.missingSymbols).toEqual([])
    expectEveryWireOnce(result, doc)
    const tally: Record<string, number> = {}
    for (const how of appearances(result).values()) tally[how] = (tally[how] ?? 0) + 1
    expect(tally).toEqual({ whole: 31, 'from+to': 1, link: 1 })
  })

  it('numbers and titles the sheets', () => {
    expect(result.sheets.map((s) => [s.number, s.title])).toEqual([
      [1, 'Supply'],
      [2, 'Inputs A1'],
      [3, 'Outputs A1'],
      [4, 'Other']
    ])
  })

  it('lets no wire cross a symbol', () => {
    expect(result.sheets.flatMap(intrusions)).toEqual([])
  })

  it('overlaps nothing and has room for everything', () => {
    expect(result.sheets.flatMap(collisions)).toEqual([])
    expect(crowded(result)).toEqual([])
  })

  it('writes no label close along the edge of a symbol, nor two that read as one', () => {
    expect(result.sheets.flatMap(closeLabels)).toEqual([])
    expect(result.sheets.flatMap((s) => tight(s, 0.4))).toEqual([])
    const { doc: bare } = generated()
    expect(layoutCircuit(bare).sheets.flatMap((s) => tight(s, 0.4))).toEqual([])
  })

  it('keeps the capitals of an upright label off the wire on their left', () => {
    const gaps = result.sheets.flatMap((sheet) =>
      sheet.texts
        .filter((t) => t.rotated && t.of.startsWith('wire:'))
        .flatMap((t) =>
          sheet.wires
            .filter((w) => `wire:${w.wireId}` === t.of)
            .flatMap((w) => segments(w.points))
            .filter(([a, b]) => a.x === b.x && a.x < t.box.x && Math.min(a.y, b.y) < t.box.y + t.box.h && Math.max(a.y, b.y) > t.box.y)
            .map(([a]) => t.box.x - a.x)
        )
    )
    expect(gaps.length).toBeGreaterThan(20)
    expect(Math.min(...gaps)).toBeCloseTo(0.6)
  })

  it('puts dots on the joins and nowhere else', () => {
    for (const sheet of result.sheets) {
      const { dots, wrong } = joins(sheet, doc)
      expect(wrong).toEqual([])
      expect(dotsOf(sheet)).toEqual(dots)
    }
  })

  it('keeps wires of different terminals apart, and arrows off the rails', () => {
    for (const sheet of result.sheets) {
      expect(contacts(sheet, doc)).toEqual([])
      expect(onRails(sheet, doc)).toEqual([])
      expect(hidden(sheet, doc)).toEqual([])
    }
  })

  it('ends every wire on its pin or its rail', () => {
    for (const sheet of result.sheets)
      for (const w of sheet.wires.filter((d) => d.part === 'whole')) {
        const ends = doc.wires.find((d) => d.id === w.wireId)!.ends
        ends.forEach((ep, i) => {
          const end = i === 0 ? w.points[0] : w.points.at(-1)!
          const hit = result.units.at(ep)!
          if ('rail' in hit) expect(sheet.rails.find((r) => r.rail.id === hit.rail.id)!.y).toBe(end.y)
          else expect(end).toEqual(pinAt(sheet, `${hit.unit.designator}:${hit.pin.label}`))
        })
        expect(w.arrow).toBe(false)
      }
  })

  it('draws the rails its wires use, in document order from the first line', () => {
    const rails = (s: SheetLayout): [string, number][] => s.rails.map((r) => [r.rail.name, r.y])
    expect(rails(supply)).toEqual([
      ['L1', TOP_RAIL_Y[0]],
      ['L2', TOP_RAIL_Y[1]],
      ['L3', TOP_RAIL_Y[2]],
      ['+24 V', TOP_RAIL_Y[3]],
      ['PE', BOTTOM_RAIL_Y[0]],
      ['0 V', BOTTOM_RAIL_Y[1]]
    ])
    expect(rails(inputs)).toEqual([
      ['+24 V', TOP_RAIL_Y[0]],
      ['0 V', BOTTOM_RAIL_Y[0]]
    ])
  })

  it('names each rail, the sheets before and after, and the splice at each joint', () => {
    const p24 = doc.circuit!.rails.find((r) => r.name === '+24 V')!.id
    const l1 = doc.circuit!.rails.find((r) => r.name === 'L1')!.id
    expect(textsOf(supply, `rail:${l1}`)).toEqual(['L1', 'XL1'])
    expect(textsOf(supply, `rail:${p24}`)).toEqual(['+24 V', '2.0 ▸', 'XP1'])
    expect(textsOf(inputs, `rail:${p24}`)).toEqual(['+24 V', '◂ 1.9', '3.0 ▸', 'XP2', 'XP2'])
    expect(textsOf(other, `rail:${p24}`)).toEqual(['+24 V', '◂ 3.9', 'XP2', 'XP2'])
  })

  it('names the only splice of a rail beside its name, on every sheet with that rail', () => {
    const rail = (name: string) => doc.circuit!.rails.find((r) => r.name === name)!
    const at = (sheets: SheetLayout[], id: string): string[][] =>
      sheets.filter((s) => s.rails.some((r) => r.rail.id === id)).map((s) => textsOf(s, `rail:${id}`))
    expect(at(result.sheets, rail('0 V').id)).toEqual([
      ['0 V', 'XM1', '2.0 ▸'],
      ['0 V', 'XM1', '◂ 1.9', '3.0 ▸'],
      ['0 V', 'XM1', '◂ 2.9', '4.0 ▸'],
      ['0 V', 'XM1', '◂ 3.9']
    ])
    for (const sheet of result.sheets)
      for (const { rail: r } of sheet.rails.filter((s) => s.rail.spliceIds.length === 1)) {
        const [name, splice] = sheet.texts.filter((t) => t.of === `rail:${r.id}`)
        const gap = splice.box.x - (name.box.x + name.box.w)
        expect(gap, r.name).toBeGreaterThan(0.5)
        expect(gap, r.name).toBeLessThan(4)
      }

    // One name is enough when the rail is called like its splice.
    const same = structuredClone(doc)
    same.circuit!.rails.find((r) => r.name === 'L1')!.name = 'XL1'
    expect(textsOf(layoutCircuit(same, catalog).sheets[0], `rail:${rail('L1').id}`)).toEqual(['XL1'])
  })

  it('names an only splice under its rail when a wire would come between the two names', () => {
    // H1 is on +24 V, and its wire crosses the rail below at x = 30. A name behind it would look like that of a joint.
    const texts = (name: string): PlacedText[] => {
      const three = machine(
        [lamp('H1', 0, 0), lamp('H2', 3, 0), lamp('H3', 6, 0)],
        [['XP1', 'H1:1'], ['XV1', 'H2:1'], ['XQ1', 'H3:1']],
        [['+24 V', 'top', 'XP1 XP2'], [name, 'top', 'XV1'], ['+5 V', 'top', 'XQ1']]
      )
      const [sheet] = layoutCircuit(three.doc, three.catalog).sheets
      expect(sheet.rails).toHaveLength(3)
      expect(collisions(sheet)).toEqual([])
      expect(sheet.crowded).toEqual([])
      expect(sheet.wires[0].points.every((p) => p.x === 30)).toBe(true)
      return sheet.texts.filter((t) => t.of === 'rail:rail-2')
    }
    // Shorter and longer names, so that the wire is behind both names, between them, and in the second.
    for (let length = 1; length <= 24; length++) {
      const [name, splice] = texts('+'.repeat(length))
      expect(splice.text).toBe('XV1')
      const end = name.box.x + name.box.w
      if (splice.box.y < TOP_RAIL_Y[1]) expect(end < 30 && splice.box.x + splice.box.w > 30, `${length}`).toBe(false)
      else expect(splice.box.x).toBe(name.box.x)
    }
    expect(texts('+24 V switched')[1].box.y).toBeGreaterThan(TOP_RAIL_Y[1])
    expect(texts('+24 V')[1].box.y).toBeLessThan(TOP_RAIL_Y[1])
  })

  it('lists where the contacts of a coil are, and at each contact where the coil is', () => {
    expect(outputs.tables).toHaveLength(1)
    expect(outputs.tables[0]).toMatchObject({
      ownerId: 'conn-K1',
      unit: 'coil',
      rows: [
        { unit: 'main', terminals: '1–2, 3–4, 5–6', ref: '1.1' },
        { unit: 'aux', terminals: '13–14', ref: '4.0' }
      ]
    })
    const printed = textsOf(outputs, 'table:conn-K1')
    for (const text of ['-K1', '13–14', 'main 1.1', 'aux 4.0']) expect(printed).toContain(text)
    expect(textsOf(supply, 'unit:conn-K1:main')).toContain('3.0')
    expect(textsOf(other, 'unit:conn-K1:aux')).toContain('3.0')
    // The coil has its table instead.
    expect(textsOf(outputs, 'unit:conn-K1:coil').sort()).toEqual(['-K1', 'A1', 'A2'])
  })

  it('refers a contact to its coil also when the record lists the contacts first', () => {
    const parts = structuredClone(circuitFixture().parts)
    const { units } = parts.find((p) => p.partNumber === 'EX-CONTACTOR')!.connector!.circuit!
    units.push(...units.splice(0, 1))
    expect(units.map((u) => u.key)).toEqual(['main', 'aux', 'coil'])
    const { sheets } = layoutCircuit(doc, new LibraryCatalog(parts))
    expect(textsOf(sheets[0], 'unit:conn-K1:main')).toContain('3.0')
    expect(textsOf(sheets[3], 'unit:conn-K1:aux')).toContain('3.0')
    expect(textsOf(sheets[2], 'unit:conn-K1:coil').sort()).toEqual(['-K1', 'A1', 'A2'])
  })

  it('follows a contact that moves', () => {
    const moved = layoutCircuit(move(doc, catalog, 'K1.aux', [4, 7, 0]), catalog)
    expect(moved.sheets[2].tables[0].rows.map((r) => r.ref)).toEqual(['1.1', '4.7'])
    expect(textsOf(moved.sheets[2], 'table:conn-K1')).toContain('aux 4.7')
  })

  it('follows a coil that moves, at every contact', () => {
    const moved = layoutCircuit(move(doc, catalog, 'K1.coil', [4, 7, 0]), catalog)
    expect(textsOf(moved.sheets[0], 'unit:conn-K1:main')).toContain('4.7')
    expect(textsOf(moved.sheets[3], 'unit:conn-K1:aux')).toContain('4.7')
    expect(moved.sheets.map((s) => s.tables.length)).toEqual([0, 0, 0, 1])
    expect(moved.sheets[3].tables[0].rows.map((r) => r.ref)).toEqual(['1.1', '4.0'])
  })

  it('names the device and every pin, and refers a later unit to the first', () => {
    expect(textsOf(supply, 'unit:conn-Q1:main').sort()).toEqual(['-Q1', '1', '2', '3', '4', '5', '6'])
    expect(textsOf(supply, 'unit:conn-A1:supply').sort()).toEqual(['-A1', '0V', '24V'])
    expect(textsOf(inputs, 'unit:conn-A1:i1').sort()).toEqual(['-A1', '1.0', 'I1'])
    expect(textsOf(other, 'unit:conn-U1:ctrl').sort()).toEqual(['-U1', '1.2', '24V', 'COM', 'DI1'])
    // A point says its name once.
    expect(textsOf(supply, 'unit:cable-CBL1:shield:a')).toEqual(['-CBL1'])
  })

  it('shows two wires on one terminal with a dot and a label each', () => {
    const pin = pinAt(supply, 'U1:PE2')
    const near = supply.dots.filter((d) => d.x === pin.x && d.y > pin.y && d.y <= pin.y + 12.5)
    expect(near).toHaveLength(1)
    const core = wireId(doc, 'U1:PE2', 'M1:PE')
    const drain = wireId(doc, 'CBL1 shield a', 'U1:PE2')
    expect(textsOf(supply, `wire:${core}`)).toEqual(['GNYE 1.5 mm²', 'CBL1 GNYE'])
    expect(textsOf(supply, `wire:${drain}`)).toEqual(['BK 0.5 mm²', 'CBL1 drain'])
  })

  it('writes the cable name on the other side of a core', () => {
    const id = wireId(doc, 'U1:U', 'M1:U')
    const [label, cable] = supply.texts.filter((t) => t.of === `wire:${id}`)
    expect([label.text, cable.text]).toEqual(['BK 1.5 mm²', 'CBL1 BK'])
    const x = supply.wires.find((w) => w.wireId === id)!.points[0].x
    expect(Math.sign(label.box.x - x)).toBe(-Math.sign(cable.box.x - x))
  })

  it('refers a wire to another sheet at both ends', () => {
    const id = wireId(doc, 'A1:Q2', 'U1:DI1')
    expect(textsOf(outputs, `wire:${id}`)).toEqual(['U1:DI1 ▸ 4.1', 'W24 WH 18 AWG'])
    expect(textsOf(other, `wire:${id}`)).toEqual(['A1:Q2 ▸ 3.1', 'W24 WH 18 AWG'])
    const q2 = pinAt(outputs, 'A1:Q2')
    const di1 = pinAt(other, 'U1:DI1')
    expect(outputs.wires.find((w) => w.wireId === id)).toEqual({
      wireId: id,
      part: 'from',
      points: [q2, { x: q2.x, y: q2.y + 5 }],
      arrow: true
    })
    expect(other.wires.find((w) => w.wireId === id)).toEqual({
      wireId: id,
      part: 'to',
      points: [di1, { x: di1.x, y: di1.y - 5 }],
      arrow: true
    })
  })

  it('lists a link inside a rail once, on the first sheet with that rail', () => {
    expect(result.sheets.map((s) => s.links.length)).toEqual([1, 0, 0, 0])
    const [link] = supply.links
    const id = wireId(doc, 'XP1', 'XP2')
    expect(link).toMatchObject({ wireId: id, from: 'XP1', to: 'XP2', label: 'W11 RD 14 AWG' })
    expect(textsOf(supply, `link:${id}`)).toEqual(['XP1 ── W11 RD 14 AWG ── XP2'])
  })

  it('keeps tables and links inside their band', () => {
    for (const sheet of result.sheets)
      for (const { rect } of [...sheet.tables, ...sheet.links]) {
        expect(rect.y).toBeGreaterThanOrEqual(TABLE_BAND.y)
        expect(rect.y + rect.h).toBeLessThanOrEqual(TABLE_BAND.y + TABLE_BAND.h)
      }
  })

  it('changes only the label of a wire whose colour changes', () => {
    for (const wire of doc.wires) {
      const next = structuredClone(doc)
      next.wires.find((w) => w.id === wire.id)!.color = { base: 'VT', stripes: ['WH'] }
      const after = layoutCircuit(next, catalog)
      const others = (r: CircuitResult): unknown =>
        r.sheets.map(({ texts, links, ...rest }) => ({
          ...rest,
          texts: texts.filter((t) => ![`wire:${wire.id}`, `link:${wire.id}`].includes(t.of)),
          links: links.filter((l) => l.wireId !== wire.id)
        }))
      expect(others(after)).toEqual(others(result))
      const own = after.sheets.flatMap((s) => [...textsOf(s, `wire:${wire.id}`), ...textsOf(s, `link:${wire.id}`)])
      expect(own.join(' ')).toContain('VT/WH')
    }
  })

  it('writes a long wire marker in full, or says that it does not fit', () => {
    const text = 'PANEL-A2/TERMINAL-STRIP-7 LOWER ROW, SPARE FOR LINE 3 HEATER'
    expect(text).toHaveLength(60)
    const wrapped: string[] = []
    for (const wire of doc.wires) {
      const marker: Label = { id: 'l1', target: { type: 'wire', wireId: wire.id }, kind: 'wireMarker', text, pos: { x: 0, y: 0 } }
      const after = layoutCircuit({ ...doc, labels: [marker] }, catalog)
      const name = wire.ends.map((e) => wireEndName(doc, e)).join(' – ')
      const named = crowded(after).some((c) => c.includes(name))
      if (named) continue
      expect(after.sheets.flatMap(collisions)).toEqual([])
      for (const sheet of after.sheets) {
        const own = [...textsOf(sheet, `wire:${wire.id}`), ...textsOf(sheet, `link:${wire.id}`)]
        if (!own.length) continue
        expect(own.join('').replace(/\s/g, '')).toContain(text.replace(/\s/g, ''))
        wrapped.push(wire.id)
      }
    }
    // Most of them have the room.
    expect(new Set(wrapped).size).toBeGreaterThan(15)
  })

  it('takes a wire marker instead of colour and gauge, after the number', () => {
    const id = wireId(doc, 'H1:2', 'XM1')
    const label = (kind: Label['kind'], text: string): Label => ({
      id: `${kind}-${text}`,
      target: { type: 'wire', wireId: id },
      kind,
      text,
      pos: { x: 0, y: 0 }
    })
    const texts = (labels: Label[]): string[] =>
      textsOf(layoutCircuit({ ...doc, labels }, catalog).sheets[3], `wire:${id}`)
    expect(texts([label('flag', 'F'), label('wireMarker', 'M-101')])).toEqual(['W25 M-101'])
    // One that is the number itself stands once.
    expect(texts([label('wireMarker', 'W25')])).toEqual(['W25'])
    expect(texts([label('wireMarker', 'W25'), label('wireMarker', 'M-101')])).toEqual(['W25 M-101'])
    expect(texts([label('wireMarker', 'W2')])).toEqual(['W25 W2'])
    expect(texts([label('flag', 'F'), label('wireMarker', '  ')])).toEqual(['W25 BU 18 AWG'])
  })

  it('lists exactly the wires of a unit that is taken away', () => {
    const next = run(doc, planUnplace(doc, { ownerId: 'conn-K1', unit: 'coil' }))
    const after = layoutCircuit(next, catalog)
    const reason = 'K1.coil has no place on a sheet'
    expect(after.notDrawn).toEqual([
      { wireId: wireId(doc, 'A1:Q1', 'K1:A1'), name: 'W21', from: 'A1:Q1', to: 'K1:A1', reason },
      { wireId: wireId(doc, 'K1:A2', 'XM1'), name: 'W22', from: 'K1:A2', to: 'XM1', reason }
    ])
    expectSound(after, next)
    expect(after.sheets.flatMap((s) => s.tables)).toEqual([])
    // Without its coil a contact refers to the first unit that is placed.
    expect(textsOf(after.sheets[3], 'unit:conn-K1:aux')).toContain('1.1')
    expect(textsOf(after.sheets[0], 'unit:conn-K1:main')).not.toContain('1.1')
  })

  it('draws boxes when there is no library, and loses no wire', () => {
    const after = layoutCircuit(doc)
    expectEveryWireOnce(after, doc)
    expect(after.missingSymbols).toEqual([
      'EX-BREAKER',
      'EX-CONTACTOR',
      'EX-INVERTER',
      'EX-MOTOR',
      'EX-PLC',
      'EX-BUTTON',
      'EX-SENSOR',
      'EX-LAMP'
    ])
  })

  it('opens a finished layout without a library, and has it back with the library', () => {
    const text = serializeDocument(doc)
    const { doc: opened, migrated } = parseDocumentWithNotes(text)
    expect(migrated).toEqual([])
    const units = layoutCircuit(opened).sheets.flatMap((s) => s.units.map((u) => u.unit))
    const boxes = units.filter((u) => u.ownerId.startsWith('conn-'))
    expect(new Set(boxes.map((u) => u.symbol))).toEqual(new Set(['box']))
    // One for each device that has a place, and none is lost.
    const placed = new Set(doc.circuit!.placements.map((p) => p.ownerId).filter((id) => id.startsWith('conn-')))
    expect(placed.size).toBe(8)
    expect(boxes.map((u) => u.ownerId).sort()).toEqual([...placed].sort())
    expect(planGenerate(opened, resolveUnits(opened))).toEqual({
      error: expect.stringMatching(/^Generate stopped: the library no longer describes /)
    })
    expect(serializeDocument(opened)).toBe(text)
    expect(layoutCircuit(opened, catalog).sheets).toEqual(result.sheets)
  })

  it('draws no wire to a place that two terminals share, and says why', () => {
    // Without the library A1 is two cells wide and lies under Q1, and K1 under M1.
    const after = layoutCircuit(doc)
    expectTrue(after, doc)
    const [first] = after.sheets
    const drawn = (a: string, b: string): boolean => first.wires.some((w) => w.wireId === wireId(doc, a, b))
    // Neither mains on Q1:1 nor 24 V on A1:24V.
    for (const [name, a, b, other] of [['W1', 'XL1', 'Q1:1', 'A1:24V'], ['W12', 'XP1', 'A1:24V', 'Q1:1']]) {
      expect(drawn(a, b)).toBe(false)
      const reason = `on sheet 1, ${b} is in the same place as ${other}`
      expect(after.notDrawn).toContainEqual({ wireId: wireId(doc, a, b), name, from: a, to: b, reason })
    }
    expect(first.crowded).toContain('Wire W1 XL1 – Q1:1 is not drawn: Q1:1 is in the same place as A1:24V.')
    expect(first.crowded).toContain('Wire W12 XP1 – A1:24V is not drawn: A1:24V is in the same place as Q1:1.')
    // A wire to another sheet is missing on both, which say where the place is.
    const why = 'A1:I1 is in the same place as Q1:3.'
    expect(first.crowded).toContain(`Wire W15 S1:14 – A1:I1 is not drawn: ${why}`)
    expect(after.sheets[1].crowded).toEqual([`Wire W15 S1:14 – A1:I1 is not drawn: on sheet 1 ${why}`])
    // Only the wires of shared places are missing.
    expect(after.notDrawn.map((n) => n.wireId)).toEqual(toSharedPlaces(after, doc))
    expect(drawn('Q1:2', 'K1:1')).toBe(true)
  })

  it('gives the same result every time and under any ids', () => {
    expect(layoutCircuit(doc, catalog).sheets).toEqual(result.sheets)
    // The same machine with wire ids in the opposite order.
    const id = (old: string): string => `z${String(1000 - Number(old.slice(1)))}`
    const next = structuredClone(doc)
    for (const w of next.wires) w.id = id(w.id)
    for (const c of next.cables) {
      c.coreWireIds = c.coreWireIds.map(id)
      if (c.shield?.drainWireId) c.shield.drainWireId = id(c.shield.drainWireId)
    }
    const plain = (r: CircuitResult): unknown =>
      r.sheets.map((s) => [s.wires.map((w) => w.points), s.dots, s.texts.map((t) => [t.text, t.box])])
    expect(plain(layoutCircuit(next, catalog))).toEqual(plain(result))
  })
})

describe('layoutCircuit, the only splice of a rail', () => {
  const poles = { in1: '1', in2: '3', in3: '5', out1: '2', out2: '4', out3: '6' }
  const breaker = (name: string, column: number, row = 0): Device => ({
    name,
    positions: '1 2 3 4 5 6',
    units: [{ key: 'main', symbol: 'breaker3', pins: poles }],
    at: [['main', column, row]]
  })
  const columns = Array.from({ length: COLS }, (_, c) => c)
  /** Three phases with a breaker in each of some columns, and +24 V under them. Rails as `[name, splices]`, wired to the first. */
  const phases = (rails: [string, string][], at = [0, 1]): SheetLayout & { doc: HarnessDocument } => {
    const first = (rail: number): string => rails[rail][1].split(' ')[0]
    const { doc, catalog } = machine(
      [...at.map((c) => breaker(`Q${c}`, c)), lamp('H1', 3, 2)],
      [...at.flatMap((c) => ['1', '3', '5'].map((pin, i): [string, string] => [first(i), `Q${c}:${pin}`])), [first(3), 'H1:1']],
      rails.map(([name, only]) => [name, 'top', only])
    )
    const result = layoutCircuit(doc, catalog)
    expect(result.notDrawn).toEqual([])
    return { ...result.sheets[0], doc }
  }

  it('stands with the name of its rail, or else at each joint, and the name of the rail stays where it is', () => {
    // The wire to L1 crosses L2 and L3 where the names of their splices would end.
    for (const [a, b, c, p] of [['XD1-L1', 'XD1-L2', 'XD1-L3', 'XP1'], ['TB1-L1-A', 'TB1-L2-A', 'TB1-L3-A', 'XD2-24V'], ['XL1', 'XL2', 'XL3', 'XP1']]) {
      const sheet = phases([['L1', a], ['L2', b], ['L3', c], ['+24 V', p]])
      expect(strayNames(sheet, sheet.doc)).toEqual([])
      expect(collisions(sheet)).toEqual([])
      expect(sheet.crowded).toEqual([])
      const texts = sheet.rails.map(({ rail }) => sheet.texts.filter((t) => t.of === `rail:${rail.id}`))
      expect(texts.map(([name]) => [name.text, name.box.x])).toEqual(['L1', 'L2', 'L3', '+24 V'].map((name) => [name, CELLS_X + 0.6]))
      const splices = texts.map(([, ...rest]) => rest.map((t) => t.text))
      if (a === 'XL1') expect(splices).toEqual([['XL1'], ['XL2'], ['XL3'], ['XP1']])
      else expect(splices).toEqual([[a, a], [b, b], [c, c], [p]])
    }
  })

  it('puts the labels of three phases so that no two read as one', () => {
    for (const at of [[0, 1], columns]) {
      const sheet = phases([['L1', 'XD1-L1'], ['L2', 'XD1-L2'], ['L3', 'XD1-L3'], ['+24 V', 'XP1']], at)
      // The last wire has no room beside the frame, so two others share a gap on the full sheet.
      expect(closeLabels(sheet).length).toBe(at === columns ? 1 : 0)
      expect(sheet.crowded).toEqual([])
      // The value with its unit, in the lines of every label.
      for (const w of sheet.wires.slice(0, 3 * at.length)) expect(textsOf(sheet, `wire:${w.wireId}`).at(-1)).toMatch(/1\.5 mm²$/)
    }
  })

  it('does so with names of every length, on four rails above and two below', () => {
    const [name, only] = ['L', 'X'].map((letter) => (i: number, length: number) => `${i}${letter.repeat(length - 1)}`)
    for (const long of [2, 3, 6, 8, 12, 24])
      for (let length = 1; length <= 24; length++) {
        const x = [1, 2, 3, 4, 5, 6].map((i) => only(i, long))
        const { doc, catalog } = machine(
          [breaker('Q1', 0), breaker('Q2', 1), lamp('H1', 3, 2), breaker('Q3', 0, 3)],
          [
            [x[0], 'Q1:1'], [x[1], 'Q1:3'], [x[2], 'Q1:5'], [x[0], 'Q2:1'], [x[1], 'Q2:3'], [x[2], 'Q2:5'], [x[3], 'H1:1'],
            ['Q3:2', x[5]], ['Q3:4', x[4]], ['Q3:6', x[5]]
          ],
          x.map((splice, i) => [name(i + 1, length), i < 4 ? 'top' : 'bottom', splice])
        )
        const { sheets, notDrawn } = layoutCircuit(doc, catalog)
        expect(notDrawn).toEqual([])
        expect(sheets[0].rails).toHaveLength(6)
        const what = `${long} and ${length}`
        expect(strayNames(sheets[0], doc), what).toEqual([])
        // Between the wires of two phases is room for ten letters.
        const noRoom = sheets[0].crowded.filter((c) => /^No room for the name of splice \S+ where wire /.test(c))
        expect(sheets[0].crowded, what).toEqual(long > 10 ? noRoom : [])
        if (!noRoom.length) expect(collisions(sheets[0]), what).toEqual([])
      }
  })

  it('keeps the name of a rail that is called like its splice, or like one of several, away from them too', () => {
    // At the left end these would stop 0.9 mm before the wire to L1, as the names of joints do.
    const names = ['XD1-L1', 'XD1-L2', 'XD1-L3', '+24V1']
    const sheet = phases(names.map((name) => [name, name]))
    expect(strayNames(sheet, sheet.doc)).toEqual([])
    expect(sheet.crowded).toEqual([])
    expect(textsOf(sheet, 'rail:rail-2')).toEqual(['XD1-L2'])

    const several = phases(names.map((name, i) => [name, `${name} XZ${i}`]))
    expect(strayNames(several, several.doc)).toEqual([])
    expect(several.crowded).toEqual([])
    expect(textsOf(several, 'rail:rail-2')).toEqual(['XD1-L2', 'XD1-L2', 'XD1-L2'])
    for (const { texts } of [sheet, several]) {
      const name = texts.find((t) => t.of === 'rail:rail-4')!
      expect(name.text).toBe('+24V1')
      expect(name.box.x).toBeGreaterThan(17.5 + 1.4)
    }
    // Another name may be close before the wire.
    const plain = phases([['L1', 'XL1'], ['L2', 'XL2'], ['L3', 'XL3'], ['+24V1', 'XP1']])
    expect(plain.texts.find((t) => t.text === '+24V1')!.box.x).toBe(CELLS_X + 0.6)
  })

  it('may be at a wire that lands on it', () => {
    const [name, only] = phases([['L1', 'XD1-1'], ['L2', 'XL2'], ['L3', 'XL3'], ['+24 V', 'XP1']]).texts.filter((t) => t.of === 'rail:rail-1')
    expect(name.box.x).toBeLessThan(11)
    expect(only.box.x + only.box.w).toBeGreaterThan(16.1)
    expect(only.box.x + only.box.w).toBeLessThan(17.5)
  })

  it('goes under the lowest rail, where the labels of the wires are, only at the left end', () => {
    const under = (name: string, splice = 'XP4'): boolean[] => {
      const sheet = phases([['L1', 'XL1'], ['L2', 'XL2'], ['L3', 'XL3'], [name, splice]])
      expect(strayNames(sheet, sheet.doc)).toEqual([])
      expect(sheet.crowded).toEqual([])
      const [rail, only] = sheet.texts.filter((t) => t.of === 'rail:rail-4')
      expect([rail.text, only.text]).toEqual([name, splice])
      return [rail.box.x < 11, only.box.y > TOP_RAIL_Y[3], only.box.x === rail.box.x]
    }
    expect(under('+24 V')).toEqual([true, true, true])
    // This one is behind the wire to L1, and its splice at the joint of H1.
    expect(under('+24 V sw')).toEqual([false, false, false])
    // This splice would end 0.7 mm before that wire, as the name of a joint does.
    expect(under('+24 V', 'XP123')).toEqual([true, false, false])
  })

  it('is at a joint on the side without a wire that crosses', () => {
    // The wire to rail A crosses rail B at x = 42.5, and the joint of B is at x = 30.
    const sides = Array.from({ length: 12 }, (_, i) => {
      const splice = 'X'.repeat(i + 1)
      const { doc, catalog } = machine([breaker('Q1', 0)], [['XA', 'Q1:5'], [splice, 'Q1:3']], [['A', 'top', 'XA'], ['B', 'top', `${splice} Y`]])
      const [sheet] = layoutCircuit(doc, catalog).sheets
      expect(sheet.crowded).toEqual([])
      const { box } = sheet.texts.find((t) => t.of === 'rail:rail-2' && t.text === splice)!
      expect(box.x > 42.5 - 1.5 || box.x + box.w < 42.5 - 1.5, splice).toBe(true)
      return box.x > 30 ? 'right' : 'left'
    })
    expect(new Set(sides)).toEqual(new Set(['right', 'left']))
  })

  it('has a note for each joint where a long name has no room', () => {
    const only = (i: number): string => `TB1-L${i}-`.padEnd(24, 'A')
    const sheet = phases([['L1', only(1)], ['L2', only(2)], ['L3', only(3)], ['+24 V', 'XP1']], columns)
    expect(strayNames(sheet, sheet.doc)).toEqual([])
    expect(sheet.crowded.length).toBeGreaterThan(0)
    for (const c of sheet.crowded) expect(c).toMatch(/^No room for the name of splice TB1-L[23]-A+ where wire /)
  })
})

describe('layoutCircuit, the sheets before and after a rail', () => {
  /** Three sheets with +24 V over a rail, and a lamp on each in `column`, whose wire to +24 V crosses the other. */
  const three = (name: string, column: number): { sheet: SheetLayout; doc: HarnessDocument } => {
    const lamps = [1, 2, 3].flatMap((s) => [lamp(`H${s}`, column, 0, s), lamp(`P${s}`, 5, 0, s)])
    const { doc, catalog } = machine(
      lamps,
      lamps.map(({ name: l }): [string, string] => [l.startsWith('H') ? 'XP1' : 'XV1', `${l}:1`]),
      [['+24 V', 'top', 'XP1'], [name, 'top', 'XV1']]
    )
    const result = layoutCircuit(doc, catalog)
    expect(result.notDrawn).toEqual([])
    return { sheet: result.sheets[1], doc }
  }
  const refs = (sheet: SheetLayout, rail: string): PlacedText[] => sheet.texts.filter((t) => t.of === `rail:${rail}` && /[◂▸]/.test(t.text))

  it('are with the name of the rail, and not behind a wire that crosses it or lands on it', () => {
    for (const column of [0, 1, 9])
      for (let length = 1; length <= 24; length++) {
        const { sheet, doc } = three('+'.repeat(length), column)
        const what = `${column} and ${length}`
        expect(strayNames(sheet, doc), what).toEqual([])
        expect(collisions(sheet), what).toEqual([])
        expect(sheet.crowded, what).toEqual([])
        for (const rail of ['rail-1', 'rail-2']) expect(refs(sheet, rail).map((t) => t.text), what).toEqual(['◂ 1.9', '3.0 ▸'])
      }
  })

  it('go under the rail where a wire comes between them and the name', () => {
    // The wire to H2 crosses at x = 30. The name ends before it, and behind the name is no room.
    const at = (length: number): string => {
      const texts = three('+'.repeat(length), 0).sheet.texts.filter((t) => t.of === 'rail:rail-2')
      const [name, ref] = [texts[0], texts.find((t) => t.text === '◂ 1.9')!]
      if (ref.box.x > 30) return 'behind the wire'
      return ref.box.y < TOP_RAIL_Y[1] ? 'beside' : `under ${name.box.x < 11}`
    }
    expect([1, 4, 9, 11].map(at)).toEqual(['beside', 'beside', 'under true', 'under true'])
  })
})

describe('layoutCircuit, the cores of a cable', () => {
  /** The fixture with `cores` as `[colour, name]` for CBL1, whose wires go from U1:U, V, W and PE2 to M1. */
  const withCores = (cores: [string, string?][], motorAt?: [number, number, number]) => {
    const { doc, catalog } = generated()
    const next = motorAt ? move(doc, catalog, 'M1.motor', motorAt) : doc
    const ids = next.cables[0].coreWireIds
    cores.forEach(([base, name], i) => {
      const wire = next.wires.find((w) => w.id === ids[i])!
      wire.color = { base }
      if (name === undefined) delete wire.coreName
      else wire.coreName = name
    })
    return { doc: next, catalog, ids }
  }
  /** The name of the cable and core at every place that shows one, core by core. */
  const named = ({ doc, catalog, ids }: ReturnType<typeof withCores>, library: LibraryCatalog | undefined = catalog): string[] => {
    const result = layoutCircuit(doc, library)
    expect(result.notDrawn).toEqual([])
    return ids.map((id) =>
      result.sheets
        .flatMap((s) => {
          const own = textsOf(s, `wire:${id}`)
          // It is the last of them, and may take several lines.
          return own.length ? [own.slice(own.findIndex((t) => t.startsWith('CBL1'))).join(' ')] : []
        })
        .join(' | ')
    )
  }

  it('names cores of one colour by their own names, on a line and on both arrows', () => {
    const cores: [string, string?][] = [['BK', 'Black-1'], ['BK', 'Black-2'], ['GY', '3'], ['GNYE', '4']]
    expect(named(withCores(cores))).toEqual(['CBL1 Black-1', 'CBL1 Black-2', 'CBL1 GY', 'CBL1 GNYE'])
    const twice = (text: string): string => `CBL1 ${text} | CBL1 ${text}`
    expect(named(withCores(cores, [4, 7, 2]))).toEqual(['Black-1', 'Black-2', 'GY', 'GNYE'].map(twice))
  })

  it('names one without a name by its place in the cable', () => {
    expect(named(withCores([['BK', 'Black-1'], ['BN'], ['BK'], ['BK', ' ']]))).toEqual([
      'CBL1 Black-1',
      'CBL1 BN',
      'CBL1 core 3',
      'CBL1 core 4'
    ])
  })

  it('never gives two cores one text, whatever they are called', () => {
    // A name that is the colour of another core, two of one name, and a name that is the place of another.
    const cases: [string, string?][][] = [
      [['BK', 'GY'], ['BK', '2'], ['GY', '3'], ['GNYE', '4']],
      [['BK', 'Black'], ['BK', 'Black'], ['BK', 'Red'], ['RD', 'Red']],
      [['BK', 'core 2'], ['BK'], ['BK', 'core 1'], ['BK', 'core 1']],
      [['BK', 'BK'], ['BK', 'BK'], ['BK', 'BK'], ['BK', 'BK']]
    ]
    for (const cores of cases) {
      const texts = named(withCores(cores))
      expect(new Set(texts).size, texts.join()).toBe(4)
    }
    expect(named(withCores(cases[0]))).toEqual(['CBL1 core 1', 'CBL1 2', 'CBL1 3', 'CBL1 GNYE'])
  })

  it('gives no place that could be the name of another core', () => {
    const texts = (...names: (string | undefined)[]): string[] => named(withCores(names.map((name) => ['BK', name])))
    expect(texts('2', undefined, '4', '5')).toEqual(['CBL1 2', 'CBL1 unnamed, place 2', 'CBL1 4', 'CBL1 5'])
    // Nor could it where the name only has that number in it, or belongs to a core that is called by its colour.
    expect(texts('Black-02', ' ', 'L3', undefined)).toEqual(['CBL1 Black-02', 'CBL1 unnamed, place 2', 'CBL1 L3', 'CBL1 core 4'])
    expect(named(withCores([['BK', '12'], ['BK'], ['GY', '2'], ['BK', '4']]))[1]).toBe('CBL1 unnamed, place 2')
    // Two of one name keep it, as it is on both of them.
    expect(texts('Black', 'Black', '1', '4')).toEqual(['CBL1 Black, place 1', 'CBL1 core 2', 'CBL1 1', 'CBL1 4'])
  })

  it('counts a core of the cable that has no wire', () => {
    // The part has a second brown core, and the harness uses one.
    const drawing = withCores([['BK', '1'], ['BN', '2'], ['GY', '3'], ['GNYE', '4']])
    const part = structuredClone(drawing.catalog.part('EX-CABLE')!)
    part.cable!.cores.push({ name: '5', color: 'BN', gauge: { value: 1.5, unit: 'mm2' } })
    const library = new LibraryCatalog([...circuitFixture().parts.filter((p) => p.kind !== 'cable'), part])
    expect(named(drawing, library)).toEqual(['CBL1 BK', 'CBL1 2', 'CBL1 GY', 'CBL1 GNYE'])
    expect(named(drawing)).toEqual(['CBL1 BK', 'CBL1 BN', 'CBL1 GY', 'CBL1 GNYE'])
  })
})

const sizeText = ({ value, unit }: Wire['gauge']): string => `${value} ${unit === 'mm2' ? 'mm²' : unit}`

/**
 * The conductor of every wire in the wiring table, found by the wire's ends, colour
 * and size: the rows have no wire id, and their order is what must not be trusted.
 */
function conductors(doc: HarnessDocument): Map<string, string> {
  const key = (from: unknown, to: unknown, colour: unknown, gauge: unknown): string => JSON.stringify([from, to, colour, gauge])
  const rows = new Map<string, string>()
  for (const row of wiringTable(doc).rows) {
    const { text, swatch } = row.conductor as { text: string; swatch: string }
    const at = key(row.from, row.to, swatch, row.size)
    expect(rows.has(at), `${at} twice in the wiring table`).toBe(false)
    rows.set(at, text)
  }
  const found = new Map(
    doc.wires.map(({ id, ends, color, gauge }) => {
      const [a, b] = ends.map((e) => describeEndpoint(doc, e))
      return [id, rows.get(key(a, b, color.base, sizeText(gauge))) ?? '']
    })
  )
  expect([...found.values()].filter((v) => v !== '')).toHaveLength(rows.size)
  return found
}

/** The number or cable of a wire, and its colour or core, as in the wiring table. */
const conductorOf = (doc: HarnessDocument, id: string): string[] => conductors(doc).get(id)!.split('.')

/** The texts of a wire at every place it is drawn: a line, each arrow or a row under the rails. */
const placesOf = (result: CircuitResult, id: string): string[][] =>
  result.sheets.flatMap((s) => [textsOf(s, `wire:${id}`), textsOf(s, `link:${id}`)].filter((list) => list.length))
/** Everything that looks like a wire number. */
const numbersIn = (texts: string[]): string[] => texts.flatMap((t) => t.match(/\bW\d+\b/g) ?? [])

/** Every wire has its number, or its cable and core, at each place it is drawn or listed, as in the wiring table. */
function expectNumbers(result: CircuitResult, doc: HarnessDocument): void {
  const table = conductors(doc)
  const cable = new Map(doc.cables.map((c) => [c.id, c.name]))
  for (const { id, cableId } of doc.wires) {
    const [name] = table.get(id)!.split('.')
    const places = placesOf(result, id)
    const listed = result.notDrawn.filter((n) => n.wireId === id)
    expect(places.length + listed.length, id).toBeGreaterThan(0)
    for (const texts of [...places, ...listed.map((n) => [n.name])]) {
      // Once for each of the two arrows if both are on one sheet.
      expect([...new Set(numbersIn(texts))], id).toEqual(cableId ? [] : [name])
      if (cableId) expect(texts.some((t) => t.startsWith(`${cable.get(cableId)} `)), id).toBe(true)
    }
  }
}

describe('layoutCircuit, the numbers of the wires', () => {
  /** The fixture with the wires of `first` before the others. */
  const ordered = (first: (w: Wire) => boolean): { doc: HarnessDocument; catalog: LibraryCatalog } => {
    const { doc, catalog } = generated()
    doc.wires = [...doc.wires.filter(first), ...doc.wires.filter((w) => !first(w))]
    return { doc, catalog }
  }

  it('prints on every wire the number of the wiring table, also after the cores of a cable', () => {
    const { doc, catalog } = ordered((w) => w.cableId !== undefined)
    expect(doc.wires.slice(0, 5).every((w) => w.cableId)).toBe(true)
    const result = layoutCircuit(doc, catalog)
    expect(result.notDrawn).toEqual([])
    expectNumbers(result, doc)
    // The number is not the wire's place in the document.
    expect(placesOf(result, wireId(doc, 'XL1', 'Q1:1'))).toEqual([['W1', 'BN', '14 AWG']])
    // The same with the wires the other way round, with wires that are not drawn, and with boxes.
    const back = ordered((w) => w.cableId !== undefined)
    back.doc.wires.reverse()
    expectNumbers(layoutCircuit(back.doc, back.catalog), back.doc)
    const less = run(doc, planUnplace(doc, { ownerId: 'conn-U1', unit: 'power' }))
    expect(layoutCircuit(less, catalog).notDrawn.length).toBeGreaterThan(5)
    expectNumbers(layoutCircuit(less, catalog), less)
    expectNumbers(layoutCircuit(doc), doc)
  })

  it('puts the number first, and in one piece', () => {
    const bare = (text: string): string => text.replace(/\s/g, '')
    let split = 0
    const drawings = [generated(), ...[1, 2, 3].map((seed) => crowd(seed)), crowd(1, true)]
    for (const { doc, catalog } of drawings) {
      const cut = new Map(computeCutList(doc).map((row) => [row.sourceId, row.ref]))
      for (const sheet of layoutCircuit(doc, catalog).sheets)
        for (const { wireId: id } of sheet.wires) {
          const wire = doc.wires.find((w) => w.id === id)!
          const number = cut.get(id)
          if (number === undefined) continue
          const own = textsOf(sheet, `wire:${id}`)
          const lines = own.filter((t) => !t.includes('▸'))
          const full = `${number} ${wire.color.base} ${sizeText(wire.gauge)}`
          // The two arrows of a wire on one sheet have the label once each.
          const times = sheet.wires.filter((w) => w.wireId === id).length
          expect(bare(lines.join(''))).toBe(bare(full).repeat(times))
          // It stands alone on its line, or before all the rest.
          const first = lines.filter((t) => numbersIn([t]).length)
          expect(first).toHaveLength(times)
          for (const line of first) expect([number, full]).toContain(line)
          split += first.filter((t) => t === number).length
        }
    }
    expect(split).toBeGreaterThan(10)
  })

  /** Links inside a rail before all other wires, which so have a number higher by `count`. */
  const withLinks = (count: number, { doc, catalog } = generated()): CircuitResult => {
    const { rails } = doc.circuit!
    const [a, b] = rails.find((r) => r.spliceIds.length > 1)!.spliceIds
    const ends: Wire['ends'] = [{ type: 'splice', spliceId: a }, { type: 'splice', spliceId: b }]
    const { cableId: _, ...plain } = structuredClone(doc.wires[0])
    doc.wires.unshift(...Array.from({ length: count }, (_, i): Wire => ({ ...plain, id: `link-${i}`, ends })))
    return layoutCircuit(doc, catalog)
  }

  it('draws the same lines whatever the numbers and colours are', () => {
    const lines = (r: CircuitResult): unknown => r.sheets.map(({ wires, dots }) => ({ wires, dots }))
    for (const drawing of [generated, ...[1, 2, 3, 4].map((seed) => () => crowd(seed, seed > 3))]) {
      // A thin wire has the shortest label, so its number and colour make the most of a difference.
      const thin = (color: WireColor): ReturnType<typeof generated> => {
        const made = drawing()
        for (const wire of made.doc.wires) Object.assign(wire, { gauge: { value: 1, unit: 'mm2' }, color })
        return made
      }
      const [short, long]: WireColor[] = [{ base: 'BK' }, { base: 'GNYE', stripes: ['WH'] }]
      const first = lines(withLinks(0, thin(short)))
      expect(lines(withLinks(100, thin(short)))).toEqual(first)
      expect(lines(withLinks(0, thin(long)))).toEqual(first)
    }
  }, 60_000)

  it('moves no other label when the numbers change and keep their length', () => {
    const [before, after] = [withLinks(10), withLinks(11)]
    const plain = (r: CircuitResult): unknown =>
      r.sheets.map(({ wires, dots, texts }) => ({
        wires,
        dots,
        texts: texts.filter((t) => !t.of.startsWith('link:')).map((t) => ({ ...t, text: t.text.replace(/\bW\d\d\b/, 'W##') }))
      }))
    expect(plain(after)).toEqual(plain(before))
    expect(after.sheets.flatMap(collisions)).toEqual([])
    expect(crowded(after)).toEqual([])
    const moved = (r: CircuitResult): string[] => numbersIn(r.sheets.flatMap((s) => s.texts.map((t) => t.text)))
    expect(moved(after)).not.toEqual(moved(before))
  })

  it('names the drain wire of a cable, on a line, on arrows and in the list', () => {
    const { doc, catalog } = generated()
    const id = doc.cables[0].shield!.drainWireId!
    expect(placesOf(layoutCircuit(doc, catalog), id)).toEqual([['BK 0.5 mm²', 'CBL1 drain']])
    const away = run(
      doc,
      planPlace(doc, resolveUnits(doc, catalog), { ownerId: 'cable-CBL1', unit: 'shield:a', sheet: 4, column: 8, row: 3 })
    )
    expect(placesOf(layoutCircuit(away, catalog), id)).toEqual([
      ['CBL1 shield a ▸ 4.8', 'BK 0.5 mm²', 'CBL1 drain'],
      [expect.stringMatching(/^U1:PE2 ▸ 1\.\d$/), 'BK 0.5 mm²', 'CBL1 drain']
    ])
    const gone = run(doc, planUnplace(doc, { ownerId: 'cable-CBL1', unit: 'shield:a' }))
    expect(layoutCircuit(gone, catalog).notDrawn).toMatchObject([{ wireId: id, name: 'CBL1 drain', from: 'CBL1 shield a' }])
  })

  it('puts the marker of a core or a drain after its name, in one label', () => {
    const cores = (text: string, motorAt?: [number, number, number]): string[][][] => {
      const { doc, catalog } = generated()
      const [cable] = doc.cables
      const ids = [cable.coreWireIds[1], cable.shield!.drainWireId!]
      doc.labels = ids.map((wireId, i) => ({ id: `l${i}`, target: { type: 'wire', wireId }, kind: 'wireMarker', text, pos: { x: 0, y: 0 } }))
      const result = layoutCircuit(motorAt ? move(doc, catalog, 'M1.motor', motorAt) : doc, catalog)
      expect(crowded(result)).toEqual([])
      // Whatever the lines, they are on one side of the wire and follow each other.
      for (const { texts, wires } of result.sheets)
        for (const id of ids) {
          const own = texts.filter((t) => t.of === `wire:${id}`)
          if (own.length < 2 || wires.some((w) => w.wireId === id && w.arrow)) continue
          const across = (t: PlacedText): number => (t.rotated ? t.box.x : t.box.y)
          expect(across(own[1]) - across(own[0])).toBeCloseTo(2.42, 1)
        }
      return ids.map((id) => placesOf(result, id))
    }
    // `W3` alone would be the third wire of the cut list.
    expect(cores('W3')).toEqual([[['CBL1 BN W3']], [['CBL1 drain W3']]])
    expect(cores('W3', [4, 7, 2])[0]).toEqual([
      [expect.stringMatching(/ ▸ /), 'CBL1 BN W3'],
      [expect.stringMatching(/ ▸ /), 'CBL1 BN W3']
    ])
    expect(cores('MOTOR 1 PHASE V')[0]).toEqual([['CBL1 BN', 'MOTOR 1', 'PHASE V']])
    // One that is the core's name stands once.
    expect(cores('CBL1 BN')[0]).toEqual([['CBL1 BN']])
  })

  it('gives a drain without a cable the number it has in the wiring table', () => {
    const { doc, catalog } = generated()
    const wire = doc.wires.find((w) => w.id === doc.cables[0].shield!.drainWireId)!
    delete wire.cableId
    expect(conductorOf(doc, wire.id)).toEqual(['W11', 'Black'])
    expect(placesOf(layoutCircuit(doc, catalog), wire.id)).toEqual([['W11 BK 0.5 mm²', 'CBL1 drain']])
    doc.labels = [{ id: 'l1', target: { type: 'wire', wireId: wire.id }, kind: 'wireMarker', text: 'W3', pos: { x: 0, y: 0 } }]
    expect(placesOf(layoutCircuit(doc, catalog), wire.id)).toEqual([['W11 W3', 'CBL1 drain']])
  })

  it('names a wire by the cable it says it is in, as the wiring table does', () => {
    const other = (doc: HarnessDocument): void =>
      void doc.cables.push({ id: 'cable-CBL2', name: 'CBL2', coreWireIds: [doc.cables[0].coreWireIds[0]] })
    // A cable that lists the core of another one does not have it.
    const { doc, catalog } = generated()
    other(doc)
    const [core, second] = doc.cables[0].coreWireIds
    expect(conductorOf(doc, core)[0]).toBe('CBL1')
    expect(placesOf(layoutCircuit(doc, catalog), core)[0]).toContain('CBL1 BK')
    expect(placesOf(layoutCircuit(doc, catalog), core)[0].join()).not.toContain('CBL2')

    // One that its cable does not list has no row there, and still a name of its own on the sheets.
    const names = (list: (doc: HarnessDocument) => void): string[] => {
      const made = generated()
      list(made.doc)
      const result = layoutCircuit(made.doc, made.catalog)
      return [core, second].map((id) => {
        const [texts] = placesOf(result, id)
        return texts.slice(texts.findIndex((t) => t.startsWith('CBL'))).join(' ')
      })
    }
    expect(names((d) => d.cables[0].coreWireIds.shift())).toEqual(['CBL1 BK', 'CBL1 BN'])
    expect(names((d) => (other(d), d.cables[0].coreWireIds.shift()))).toEqual(['CBL1 BK', 'CBL1 BN'])
    // Two of one colour without a name.
    const same = (d: HarnessDocument): void => {
      d.cables[0].coreWireIds.shift()
      for (const wire of d.wires.filter((w) => [core, second].includes(w.id))) Object.assign(wire, { color: { base: 'BK' }, coreName: undefined })
    }
    expect(names(same)).toEqual(['CBL1 not listed 1', 'CBL1 core 1'])
    // A core that is said to be the drain as well. The real drain, black too, is now one that is not listed.
    expect(names((d) => (d.cables[0].shield!.drainWireId = core))).toEqual(['CBL1 1', 'CBL1 BN'])
  })

  it('breaks the row of a link after the number, not inside what follows it', () => {
    const rows = (a: string, b: string): string[] => {
      const { doc, catalog } = machine([lamp('H1', 0, 0)], [[a, b]], [['+24 V', 'top', `${a} ${b}`]])
      return textsOf(layoutCircuit(doc, catalog).sheets[0], 'link:w1')
    }
    expect(rows('XP1', 'XP2')).toEqual(['XP1 ── W1 BK 1.5 mm² ── XP2'])
    expect(rows('TERM-24V-1', 'TERM-24V-2')).toEqual(['TERM-24V-1 ── W1 BK 1.5 mm²', '── TERM-24V-2'])
    expect(rows('PANEL-A2-24V-10', 'PANEL-A2-24V-11')).toEqual(['PANEL-A2-24V-10 ── W1', 'BK 1.5 mm² ── PANEL-A2-24V-11'])
  })

  it('names the cable and core of a link inside a rail', () => {
    const { doc, catalog } = generated()
    const wire = doc.wires.find((w) => w.id === doc.cables[0].coreWireIds[0])!
    wire.ends = [{ type: 'splice', spliceId: 'splice-XP1' }, { type: 'splice', spliceId: 'splice-XP2' }]
    const row = (): string => placesOf(layoutCircuit(doc, catalog), wire.id)[0].join(' ')
    expect(row()).toBe('XP1 ── CBL1 BK 1.5 mm² ── XP2')
    doc.wires.find((w) => w.id === doc.cables[0].coreWireIds[1])!.color.base = 'BK'
    expect(row()).toBe('XP1 ── CBL1 1 BK 1.5 mm² ── XP2')
    doc.labels = [{ id: 'l1', target: { type: 'wire', wireId: wire.id }, kind: 'wireMarker', text: 'W3', pos: { x: 0, y: 0 } }]
    expect(row()).toBe('XP1 ── CBL1 1 W3 ── XP2')
  })
})

describe('layoutCircuit, sheets that do not fit', () => {
  it('leaves out a fifth top rail and a third bottom rail, and says so', () => {
    const lamps = [0, 1, 2, 3, 4].map((c) => lamp(`H${c + 1}`, c, 0))
    const rails: [string, 'top' | 'bottom', string][] = [
      ...['A', 'B', 'C', 'D', 'E'].map((n): [string, 'top', string] => [`+${n}`, 'top', `XT${n}`]),
      ...['A', 'B', 'C'].map((n): [string, 'bottom', string] => [`-${n}`, 'bottom', `XB${n}`])
    ]
    const { doc, catalog } = machine(
      lamps,
      [
        ...lamps.map((l, i): [string, string] => [`${l.name}:1`, `XT${'ABCDE'[i]}`]),
        ...lamps.slice(0, 3).map((l, i): [string, string] => [`XB${'ABC'[i]}`, `${l.name}:2`])
      ],
      rails
    )
    const result = layoutCircuit(doc, catalog)
    const [sheet] = result.sheets
    expect(sheet.rails.map((r) => r.rail.name)).toEqual(['+A', '+B', '+C', '+D', '-A', '-B'])
    expect(sheet.crowded).toHaveLength(2)
    expect(sheet.crowded[0]).toContain('+E')
    expect(sheet.crowded[1]).toContain('-C')
    expect(sheet.wires.find((w) => w.wireId === 'w5')).toMatchObject({ part: 'whole', arrow: true })
    expect(textsOf(sheet, 'wire:w5')).toEqual(['XTE ▸ +E', 'W5 BK 1.5 mm²'])
    expect(textsOf(sheet, 'wire:w8')).toEqual(['XBC ▸ -C', 'W8 BK 1.5 mm²'])
    expect(collisions(sheet)).toEqual([])
    expectSound(result, doc)
  })

  it('turns a wire that has no way into two arrows, and names it', () => {
    // A box two rows high over H1's lower pin.
    const { doc, catalog } = machine(
      [
        lamp('H1', 2, 1),
        lamp('H3', 5, 1),
        { name: 'A1', positions: '1 2 3 4 5', units: [{ key: 'b', symbol: 'box', left: ['1', '2', '3', '4', '5'] }], at: [['b', 2, 1]] }
      ],
      [['H1:2', 'H3:1']]
    )
    const result = layoutCircuit(doc, catalog)
    const [sheet] = result.sheets
    expect(sheet.units).toHaveLength(3)
    expect(sheet.wires.map((w) => [w.part, w.arrow])).toEqual([
      ['from', true],
      ['to', true]
    ])
    expect(textsOf(sheet, 'wire:w1')).toEqual(expect.arrayContaining(['H3:1 ▸ 1.5', 'H1:2 ▸ 1.2']))
    expect(sheet.crowded).toContain('No free way for wire W1 H1:2 – H3:1, so it is drawn as two arrows.')
    expect(sheet.crowded).toContain('A1.b and H1.u overlap.')
    expectEveryWireOnce(result, doc)
  })

  it('draws the rail end of a wire that has no way to its rail', () => {
    const { doc, catalog } = machine(
      [
        lamp('H1', 2, 1),
        { name: 'A1', positions: '1 2 3 4 5', units: [{ key: 'b', symbol: 'box', left: ['1', '2', '3', '4', '5'] }], at: [['b', 2, 1]] }
      ],
      [['H1:2', 'XM1']],
      [['0 V', 'bottom', 'XM1 XM2']]
    )
    const [sheet] = layoutCircuit(doc, catalog).sheets
    const to = sheet.wires.find((w) => w.part === 'to')!
    expect(to.points[0].y).toBe(BOTTOM_RAIL_Y[0])
    expect(sheet.dots).toContainEqual(to.points[0])
    expect(textsOf(sheet, 'wire:w1')).toEqual(expect.arrayContaining(['XM1 ▸ 0 V', 'H1:2 ▸ 1.2']))
    expect(textsOf(sheet, 'rail:rail-1')).toContain('XM1')
    expect(sheet.crowded.some((c) => c.includes('H1:2 – XM1'))).toBe(true)
  })

  it('survives a unit that runs off the sheet, and names it', () => {
    const { doc, catalog } = machine(
      [
        lamp('H1', 2, 0),
        { name: 'A1', positions: '1 2 3 4', units: [{ key: 'b', symbol: 'box', top: ['1', '2', '3', '4'] }], at: [['b', 9, 0]] }
      ],
      [
        ['H1:1', 'A1:4'],
        ['H1:2', 'A1:1']
      ]
    )
    const result = layoutCircuit(doc, catalog)
    expectEveryWireOnce(result, doc)
    expect(result.sheets[0].units).toHaveLength(2)
    expect(crowded(result).some((c) => c.includes('A1.b'))).toBe(true)
    expect(crowded(result).some((c) => c.includes('H1:1 – A1:4'))).toBe(true)
  })

  it('draws no arrow along a rail', () => {
    // The fifth terminal is level with the second bottom rail.
    const five = ['1', '2', '3', '4', '5']
    const { doc, catalog } = machine(
      [
        lamp('H1', 0, 0),
        lamp('H2', 1, 0),
        lamp('H3', 0, 0, 2),
        { name: 'A1', positions: five.join(' '), units: [{ key: 'b', symbol: 'box', left: five }], at: [['b', 4, 4]] }
      ],
      [
        ['H1:2', 'XPE'],
        ['H2:2', 'XM1'],
        ['A1:5', 'H3:1'],
        ['A1:4', 'H3:2']
      ],
      [
        ['PE', 'bottom', 'XPE'],
        ['0 V', 'bottom', 'XM1']
      ]
    )
    const result = layoutCircuit(doc, catalog)
    expect(pinAt(result.sheets[0], 'A1:5').y).toBe(BOTTOM_RAIL_Y[1])
    expectTrue(result, doc)
    const reason = 'on sheet 1, its arrow at A1:5 would touch rail 0 V'
    expect(result.notDrawn).toEqual([{ wireId: 'w3', name: 'W3', from: 'A1:5', to: 'H3:1', reason }])
    expect(crowded(result)).toContain('Wire W3 A1:5 – H3:1 is not drawn: its arrow at A1:5 would touch rail 0 V.')
    // Without that rail there is room.
    const [, , ...others] = doc.wires
    const free = { ...doc, wires: [doc.wires[0], ...others] }
    expect(layoutCircuit(free, catalog).notDrawn).toEqual([])
  })

  it('names the arrows of a junction that lie on each other', () => {
    // A junction has four sides, and six wires that go to another sheet.
    const { doc, catalog } = machine(
      Array.from({ length: 6 }, (_, i) => lamp(`H${i + 1}`, i, 0, 2)),
      Array.from({ length: 6 }, (_, i): [string, string] => ['SP1', `H${i + 1}:1`])
    )
    doc.circuit!.placements.push({ ownerId: 'SP1', unit: 'self', sheetId: 'sheet-1', column: 4, row: 2 })
    const result = layoutCircuit(doc, catalog)
    expectSound(result, doc)
    expect(result.notDrawn).toEqual([])
    const [{ wires, crowded: said }] = result.sheets
    expect(wires).toHaveLength(6)
    expect(said.filter((c) => c.endsWith('lie on each other.'))).toHaveLength(2)
    expect(said).toContain('The arrows of wires W5 SP1 – H5:1 and W1 SP1 – H1:1 lie on each other.')
  })

  it('draws no wire to a place that two terminals share, whichever wires they have', () => {
    const box = (name: string): Device => ({
      name,
      positions: '1',
      units: [{ key: 'b', symbol: 'box', top: ['1'] }],
      at: [['b', 0, 0]]
    })
    const draw = (list: [string, string][]): [notDrawn: string[], said: string[]] => {
      const { doc, catalog } = machine([box('A1'), box('A2'), lamp('H1', 3, 0), lamp('H2', 0, 0, 2)], list, [
        ['+24 V', 'top', 'XP1']
      ])
      const result = layoutCircuit(doc, catalog)
      expectTrue(result, doc)
      return [result.notDrawn.map((n) => `${n.from} – ${n.to}`), result.sheets[0].crowded.slice(1)]
    }
    // Within the sheet, to another sheet and to a rail, each with the other terminal without a wire.
    for (const far of ['H1:1', 'H2:1', 'XP1'])
      expect(draw([['A1:1', far], ['H1:2', 'XP1']])).toEqual([
        [`A1:1 – ${far}`],
        [`Wire W1 A1:1 – ${far} is not drawn: A1:1 is in the same place as A2:1.`]
      ])
    // With a wire each, and with one wire between the two.
    expect(draw([['A2:1', 'H1:1'], ['H2:1', 'A1:1']])[0]).toEqual(['A2:1 – H1:1', 'H2:1 – A1:1'])
    expect(draw([['A1:1', 'A2:1']])).toEqual([
      ['A1:1 – A2:1'],
      ['Wire W1 A1:1 – A2:1 is not drawn: A1:1 is in the same place as A2:1.']
    ])
  })

  it('says on both sheets of a wire which one has the shared place', () => {
    const { doc, catalog } = machine([lamp('H1', 0, 0), lamp('H2', 0, 0, 2), lamp('H3', 0, 0, 2)], [['H1:1', 'H3:1']])
    expect(layoutCircuit(doc, catalog).sheets.map((s) => s.crowded.at(-1))).toEqual([
      'Wire W1 H1:1 – H3:1 is not drawn: on sheet 2 H3:1 is in the same place as H2:1.',
      'Wire W1 H1:1 – H3:1 is not drawn: H3:1 is in the same place as H2:1.'
    ])
  })

  it('counts a terminal the document does not have, a junction, and a device of the same name', () => {
    const { doc, catalog } = machine(
      [lamp('H1', 0, 0), lamp('H2', 0, 0), lamp('H3', 2, 0)],
      [
        ['H1:1', 'H3:1'],
        ['SP1', 'H3:2']
      ]
    )
    doc.connectors[1].designator = 'H1'
    doc.splices.push({ id: 'SP2', designator: 'SP2', kind: 'clip' })
    for (const ownerId of ['SP1', 'SP2'])
      doc.circuit!.placements.push({ ownerId, unit: 'self', sheetId: 'sheet-1', column: 4, row: 2 })
    const reasons = (): string[] =>
      crowded(layoutCircuit(doc, catalog)).filter((c) => c.includes('is in the same place as'))
    const second = 'Wire W2 SP1 – H3:2 is not drawn: SP1 is in the same place as SP2.'
    expect(reasons()).toEqual(['Wire W1 H1:1 – H3:1 is not drawn: H1:1 is in the same place as H1:1.', second])
    doc.connectors[1].designator = 'H2'
    doc.connectors[1].cavities = []
    expect(reasons()).toEqual(['Wire W1 H1:1 – H3:1 is not drawn: H1:1 is in the same place as H2:1.', second])
  })

  it('takes a wire away at both ends, and gives its room to others', () => {
    // The fifth terminal is level with a bottom rail, so that its wire is not drawn. H3:1 has another one.
    const five = ['1', '2', '3', '4', '5']
    const { doc, catalog } = machine(
      [
        lamp('H1', 0, 0),
        lamp('H2', 1, 0),
        lamp('H3', 0, 0, 2),
        { name: 'A1', positions: five.join(' '), units: [{ key: 'b', symbol: 'box', left: five }], at: [['b', 4, 4]] }
      ],
      [
        ['H1:2', 'XPE'],
        ['H2:2', 'XM1'],
        ['A1:5', 'H3:1'],
        ['H1:1', 'H3:1']
      ],
      [
        ['PE', 'bottom', 'XPE'],
        ['0 V', 'bottom', 'XM1']
      ]
    )
    const result = layoutCircuit(doc, catalog)
    expectTrue(result, doc)
    expect(result.notDrawn.map((n) => n.wireId)).toEqual(['w3'])
    // Alone on its terminal the arrow of the other goes straight up.
    const { x, y } = pinAt(result.sheets[1], 'H3:1')
    expect(result.sheets[1].wires).toEqual([{ wireId: 'w4', part: 'to', points: [{ x, y }, { x, y: y - 5 }], arrow: true }])
  })

  it('counts the column of the far pin, not of its unit', () => {
    const { doc, catalog } = machine(
      [
        lamp('H1', 0, 0),
        {
          name: 'A1',
          positions: '1 2 3 4',
          units: [{ key: 'b', symbol: 'box', top: ['1', '2', '3', '4'] }],
          at: [['b', 3, 0, 2]]
        }
      ],
      [
        ['H1:1', 'A1:1'],
        ['H1:2', 'A1:4']
      ]
    )
    const [sheet] = layoutCircuit(doc, catalog).sheets
    expect(textsOf(sheet, 'wire:w1')).toContain('A1:1 ▸ 2.3')
    expect(textsOf(sheet, 'wire:w2')).toContain('A1:4 ▸ 2.4')
  })
})

describe('layoutCircuit, terminals and texts', () => {
  const sided: Device = {
    name: 'A1',
    positions: 'L1 L2 L3 I1 I2 I3 I4 O1 O2 O3 O4 N1 N2 N3',
    units: [
      {
        key: 'b',
        symbol: 'box',
        top: ['L1', 'L2', 'L3'],
        left: ['I1', 'I2', 'I3', 'I4'],
        right: ['O1', 'O2', 'O3', 'O4'],
        bottom: ['N1', 'N2', 'N3']
      }
    ],
    at: [['b', 4, 1]]
  }

  it('keeps side and top terminals of a box apart, labels and arrows', () => {
    // Every terminal goes to another sheet.
    const lamps = Array.from({ length: 7 }, (_, i) => lamp(`H${i + 1}`, i, 0, 2))
    const ends = lamps.flatMap((l) => [`${l.name}:1`, `${l.name}:2`])
    const pins = sided.positions.split(' ')
    const only = (names: string[]): CircuitResult => {
      const { doc, catalog } = machine([sided, ...lamps], names.map((n) => [`A1:${n}`, ends[pins.indexOf(n)]]))
      const result = layoutCircuit(doc, catalog)
      expectSound(result, doc)
      return result
    }
    // The left pin at (5, 10) and the top pin at (7.5, 7.5).
    const pair = only(['L1', 'I1'])
    expect(crowded(pair)).toEqual([])
    expect(collisions(pair.sheets[0])).toEqual([])
    const all = only(pins)
    expect(crowded(all)).toEqual([])
    expect(collisions(all.sheets[0])).toEqual([])
    // Each label is beside its own pin: nearer to it than any other label is.
    const labels = all.sheets[0].texts.filter((t) => t.of === 'unit:conn-A1:b' && pins.includes(t.text))
    expect(labels.map((t) => t.text).sort()).toEqual([...pins].sort())
    const away = (t: PlacedText, p: Vec2): number =>
      Math.hypot(
        Math.max(t.box.x - p.x, 0, p.x - t.box.x - t.box.w),
        Math.max(t.box.y - p.y, 0, p.y - t.box.y - t.box.h)
      )
    for (const name of pins) {
      const p = pinAt(all.sheets[0], `A1:${name}`)
      const [nearest] = [...labels].sort((a, b) => away(a, p) - away(b, p))
      expect(nearest.text).toBe(name)
      expect(away(nearest, p)).toBeLessThan(1.5)
    }
  })

  it('keeps the arrows of two boxes that face each other apart', () => {
    // 10 mm lie between them: two arrows of full length would meet and look like one wire.
    const box = (name: string, side: 'left' | 'right', column: number): Device => ({
      name,
      positions: '1 2 3',
      units: [{ key: 'b', symbol: 'box', [side]: ['1', '2', '3'] }],
      at: [['b', column, 1]]
    })
    const lamps = [0, 1, 2].map((c) => lamp(`H${c + 1}`, c, 0, 2))
    const { doc, catalog } = machine(
      [box('A1', 'right', 2), box('A2', 'left', 3), ...lamps],
      [1, 2, 3].flatMap((n): [string, string][] => [
        [`A1:${n}`, `H${n}:1`],
        [`A2:${n}`, `H${n}:2`]
      ])
    )
    const result = layoutCircuit(doc, catalog)
    expect(result.sheets[0].wires.filter((w) => w.arrow)).toHaveLength(6)
    expectSound(result, doc)
  })

  it('keeps the arrows of two terminals in a corner of the sheet apart', () => {
    // 5 mm between the terminals and 5 mm to the frame, with two arrows each.
    const lamps = [0, 1, 2, 3].map((c) => lamp(`H${c + 1}`, c, 0, 2))
    for (const order of [['1', '1', '2', '2'], ['2', '2', '1', '1'], ['2', '1', '2', '1']]) {
      const { doc, catalog } = machine(
        [{ name: 'A1', positions: '1 2', units: [{ key: 'b', symbol: 'box', left: ['1', '2'] }], at: [['b', 0, 4]] }, ...lamps],
        order.map((n, i) => [`A1:${n}`, `H${i + 1}:1`])
      )
      const result = layoutCircuit(doc, catalog)
      expect(result.sheets[0].wires.filter((w) => w.arrow)).toHaveLength(4)
      expectSound(result, doc)
    }
  })

  it('routes wires from every side of a box', () => {
    const lamps = Array.from({ length: 7 }, (_, i) => lamp(`H${i + 1}`, i + (i > 3 ? 2 : 0), i > 3 ? 3 : 0))
    const ends = lamps.flatMap((l) => [`${l.name}:1`, `${l.name}:2`])
    const { doc, catalog } = machine(
      [sided, ...lamps],
      sided.positions.split(' ').map((n, i) => [`A1:${n}`, ends[i]])
    )
    const result = layoutCircuit(doc, catalog)
    expectSound(result, doc)
    expect(result.sheets.flatMap(collisions)).toEqual([])
  })

  it('goes sideways when the pin has other wires, one arrow to each side', () => {
    const { doc, catalog } = machine(
      [lamp('H1', 2, 0), lamp('H2', 2, 1), lamp('H3', 0, 0, 2), lamp('H4', 1, 0, 2)],
      [
        ['H1:2', 'H2:1'],
        ['H1:2', 'H3:1'],
        ['H1:2', 'H4:1']
      ]
    )
    const result = layoutCircuit(doc, catalog)
    const [sheet] = result.sheets
    const pin = pinAt(sheet, 'H1:2')
    const knee = { x: pin.x, y: pin.y + 5 }
    expect(sheet.wires.find((w) => w.wireId === 'w1')!.points).toHaveLength(2)
    const stubs = ['w2', 'w3'].map((id) => sheet.wires.find((w) => w.wireId === id)!.points)
    expect(stubs).toEqual([
      [pin, knee, { x: knee.x + 5, y: knee.y }],
      [pin, knee, { x: knee.x - 5, y: knee.y }]
    ])
    expect(sheet.dots).toEqual([knee])
    expect(collisions(sheet)).toEqual([])
    expect(crowded(result)).toEqual([])
    expectSound(result, doc)
  })

  it('draws a junction, an end mark and a shield by name, clear of their wires', () => {
    const { doc, catalog } = machine(
      [lamp('H1', 0, 0), lamp('H2', 2, 0), lamp('H3', 0, 2), lamp('H4', 2, 2)],
      [
        ['H1:2', 'SP1'],
        ['H2:2', 'SP1'],
        ['SP1', 'H3:1'],
        ['SP1', 'H4:1']
      ]
    )
    doc.freeTerminals = [{ id: 'T1', designator: 'T1', kind: 'ring', landsOn: 'M6 GND' }]
    doc.wires.push({
      id: 'w5',
      ends: [{ type: 'cavity', cavityId: 'H4:2' }, { type: 'freeTerminal', terminalId: 'T1' }],
      color: { base: 'GNYE' },
      gauge: { value: 6, unit: 'mm2' }
    })
    doc.circuit!.placements.push(
      { ownerId: 'SP1', unit: 'self', sheetId: 'sheet-1', column: 1, row: 1 },
      { ownerId: 'T1', unit: 'self', sheetId: 'sheet-1', column: 4, row: 3 }
    )
    const result = layoutCircuit(doc, catalog)
    const [sheet] = result.sheets
    expect(sheet.units.filter((u) => u.rect === null)).toHaveLength(2)
    expect(textsOf(sheet, 'unit:SP1:self')).toEqual(['-SP1'])
    expect(textsOf(sheet, 'unit:T1:self')).toEqual(['-T1 M6 GND'])
    // Four wires, four sides, and one dot where they meet.
    expect(sheet.dots).toEqual([{ x: CELLS_X + COL_W + 20, y: CELLS_Y + ROW_H + 20 }])
    expect(collisions(sheet)).toEqual([])
    expect(crowded(result)).toEqual([])
    expectSound(result, doc)
  })

  it('says which contacts are unused, and gives a long table a second column', () => {
    const contacts = Array.from({ length: 14 }, (_, i) => twoPole(`c${i}`, 'no', `${i}3`, `${i}4`))
    const positions = ['A1', 'A2', ...contacts.flatMap((c) => Object.values(c.symbol === 'box' ? {} : c.pins))]
    const { doc, catalog } = machine(
      [{ name: 'K1', positions: positions.join(' '), units: [twoPole('coil', 'coil', 'A1', 'A2'), ...contacts], at: [['coil', 9, 0], ['c3', 0, 0]] }],
      []
    )
    const [sheet] = layoutCircuit(doc, catalog).sheets
    const rows = sheet.tables.flatMap((t) => t.rows)
    expect(sheet.tables.length).toBeGreaterThan(1)
    expect(rows.map((r) => r.unit)).toEqual(contacts.map((c) => c.key))
    expect(rows.filter((r) => r.ref !== null)).toEqual([{ unit: 'c3', terminals: '33–34', ref: '1.0' }])
    expect(textsOf(sheet, 'table:conn-K1')).toContain('c4 unused')
    expect(collisions(sheet)).toEqual([])
    expect(sheet.crowded).toEqual([])
  })

  it('prints a long device name in full over its contact table', () => {
    const name = 'K1-LINE-CONTACTOR-MAIN-CONVEYOR-NORTH-SIDE'
    const { doc, catalog } = machine(
      [
        {
          name,
          positions: 'A1 A2 13 14',
          units: [twoPole('coil', 'coil', 'A1', 'A2'), twoPole('aux', 'no', '13', '14')],
          at: [['coil', 0, 0], ['aux', 1, 0]]
        }
      ],
      []
    )
    const [sheet] = layoutCircuit(doc, catalog).sheets
    const [table] = sheet.tables
    const printed = sheet.texts.filter((t) => t.of === `table:conn-${name}`)
    const row = printed.findIndex((t) => t.text === '13–14')
    expect(row).toBeGreaterThan(1)
    expect(printed.slice(0, row).map((t) => t.text).join('')).toBe(`-${name}`)
    for (const { box } of printed) expect(box.y + box.h).toBeLessThanOrEqual(table.rect.y + table.rect.h)
    expect(collisions(sheet)).toEqual([])
    expect(sheet.crowded).toEqual([])
  })

  it('tells of a contact table that has no room, with what it would say', () => {
    const contacts = Array.from({ length: 10 }, (_, i) => twoPole(`c${i}`, 'no', `${i}3`, `${i}4`))
    const positions = ['A1', 'A2', ...contacts.flatMap((c) => Object.values(c.symbol === 'box' ? {} : c.pins))].join(' ')
    const relays = Array.from({ length: 11 }, (_, i): Device => ({
      name: `K${i + 1}`,
      positions,
      units: [twoPole('coil', 'coil', 'A1', 'A2'), ...contacts],
      at: [['coil', i % 10, Math.floor(i / 10)]]
    }))
    const { doc, catalog } = machine(relays, [])
    const [sheet] = layoutCircuit(doc, catalog).sheets
    expect(new Set(sheet.tables.map((t) => t.ownerId)).size).toBe(10)
    expect(sheet.crowded).toHaveLength(1)
    expect(sheet.crowded[0]).toContain('K11')
    expect(sheet.crowded[0]).toContain('93–94')
    expect(sheet.notes[0].refs).toEqual([{ kind: 'connector', id: 'conn-K11' }])
    expect(collisions(sheet)).toEqual([])
  })

  it('tells of device texts that do not fit', () => {
    const { doc, catalog } = machine([lamp('H1', 0, 0)], [])
    doc.connectors[0].designator = 'A designator that goes on and on, far beyond what fits in one cell of the sheet '.repeat(3)
    const result = layoutCircuit(doc, catalog)
    expect(crowded(result)).toHaveLength(1)
    expect(crowded(result)[0]).toContain('A designator')
  })

  it('puts a rail link on the first sheet when no wire uses the rail', () => {
    const { doc, catalog } = machine([lamp('H1', 0, 0)], [['XP1', 'XP2']], [['+24 V', 'top', 'XP1 XP2']])
    const result = layoutCircuit(doc, catalog)
    expect(result.sheets[0].links).toMatchObject([{ from: 'XP1', to: 'XP2', railId: 'rail-1' }])
    doc.circuit!.sheets = []
    doc.circuit!.placements = []
    expect(layoutCircuit(doc, catalog).notDrawn).toEqual([
      { wireId: 'w1', name: 'W1', from: 'XP1', to: 'XP2', reason: 'there is no sheet yet' }
    ])
  })
})

describe('a full table band', () => {
  it('keeps every rail link, and writes out those without room', () => {
    const links = Array.from({ length: 140 }, (_, i): [string, string] => [`X${i}`, `X${i + 1}`])
    const splices = Array.from({ length: 141 }, (_, i) => `X${i}`).join(' ')
    const { doc, catalog } = machine([lamp('H1', 0, 0)], links, [['+24 V', 'top', splices]])
    const result = layoutCircuit(doc, catalog)
    const [sheet] = result.sheets
    expectEveryWireOnce(result, doc)
    const printed = sheet.links.filter((l) => textsOf(sheet, `link:${l.wireId}`).length > 0)
    expect(printed.length).toBeGreaterThan(50)
    expect(printed.length).toBeLessThan(140)
    for (const l of sheet.links.filter((l) => !printed.includes(l)))
      expect(sheet.notes).toContainEqual({
        text: `No room for the link ${l.from} – ${l.to} of rail +24 V (${l.wireId.toUpperCase()} BK 1.5 mm²).`,
        refs: [{ kind: 'wire', id: l.wireId }]
      })
    expect(sheet.crowded).toHaveLength(140 - printed.length)
    expect(collisions(sheet)).toEqual([])
  })
})

describe('a full sheet', () => {
  // Three-pole symbols in every cell, each wired straight down, plus wires that wander.
  const poles = { in1: '1', in2: '3', in3: '5', out1: '2', out2: '4', out3: '6' }
  const name = (c: number, r: number): string => `K${r * 10 + c + 1}`
  const devices = Array.from({ length: 50 }, (_, i): Device => ({
    name: name(i % 10, Math.floor(i / 10)),
    positions: '1 2 3 4 5 6',
    units: [{ key: 'm', symbol: 'contact3', pins: poles }],
    at: [['m', i % 10, Math.floor(i / 10)]]
  }))
  const wires = devices.flatMap((_, i): [string, string][] => {
    const [c, r] = [i % 10, Math.floor(i / 10)]
    if (r === 0) return [[`XL1`, `${name(c, r)}:1`], [`XL2`, `${name(c, r)}:3`], [`XL3`, `${name(c, r)}:5`]]
    const above = name(c, r - 1)
    return [
      [`${above}:2`, `${name(c, r)}:1`],
      [`${above}:4`, `${name(c, r)}:3`],
      [`${above}:6`, `${name((c + (r === 2 ? 1 : 0)) % 10, r)}:5`]
    ]
  })
  const { doc, catalog } = machine(devices, wires, [
    ['L1', 'top', 'XL1'],
    ['L2', 'top', 'XL2'],
    ['L3', 'top', 'XL3']
  ])
  const result = layoutCircuit(doc, catalog)

  it('keeps to every rule and names what does not fit', () => {
    expectSound(result, doc)
    const [sheet] = result.sheets
    const named = (id: string): boolean => {
      const ends = doc.wires.find((w) => w.id === id)!.ends.map((e) => wireEndName(doc, e))
      return sheet.crowded.some((c) => c.includes(ends.join(' – ')))
    }
    for (const w of sheet.wires.filter((d) => d.part !== 'whole')) expect(named(w.wireId)).toBe(true)
    // A text may only be in the way of something if its wire is named.
    const clear = { ...sheet, texts: sheet.texts.filter((t) => !t.of.startsWith('wire:') || !named(t.of.slice(5))) }
    expect(collisions(clear)).toEqual([])
  })
})

/** Boxes with terminals on all sides in most cells of two sheets, and far more wires than there is room for. */
function crowd(seed: number, stacked = false): { doc: HarnessDocument; catalog: LibraryCatalog } {
  const sides = ['top', 'right', 'bottom', 'left'] as const
  let state = seed
  const upTo = (n: number): number => {
    state = (state * 1103515245 + 12345) % 2 ** 31
    return Math.floor((state / 2 ** 31) * n)
  }
  const devices: Device[] = []
  for (let i = 0; i < 100; i++) {
    const box: Units[number] = { key: 'b', symbol: 'box' }
    let count = 0
    for (const side of sides) box[side] = Array.from({ length: upTo(stacked ? 7 : 4) }, () => String(++count))
    if (count === 0 || upTo(5) === 0) continue
    const positions = Array.from({ length: count }, (_, n) => String(n + 1)).join(' ')
    // Stacked, every third one is in the cell of its neighbour.
    const column = stacked && i % 3 === 1 ? (i - 1) % 10 : i % 10
    devices.push({ name: `A${i}`, positions, units: [box], at: [['b', column, Math.floor(i / 10) % 5, i < 50 ? 1 : 2]] })
  }
  const ends = devices.flatMap((d) => d.positions.split(' ').map((p) => `${d.name}:${p}`))
  const wires = Array.from({ length: 140 }, (): [string, string] => {
    const a = upTo(ends.length - 1)
    const b = [ends[a + 1], ends[Math.min(ends.length - 1, a + 1 + upTo(12))], ends[upTo(a)] ?? ends[a + 1], 'XP1', 'XM1'][upTo(5)]
    return [ends[a], b]
  })
  return machine(devices, wires, [
    ['+24 V', 'top', 'XP1 XP2'],
    ['0 V', 'bottom', 'XM1 XM2']
  ])
}

/** All that the sheets say is in the findings, and nothing is there twice. */
function expectOneFindingEach(result: CircuitResult, doc: HarnessDocument): void {
  const key = ({ ruleId, message, refs }: Omit<Finding, 'severity'>): string => JSON.stringify([ruleId, message, refs])
  const found = circuitFindings(doc, result).map(key)
  expect(found).toEqual([...new Set(found)])
  const said = result.sheets.flatMap(({ number, notes }) =>
    notes
      .filter((n) => n.kind !== 'not-drawn')
      .map(({ kind, text, refs }) =>
        key({ ruleId: kind ? 'circuit-cell-conflict' : 'circuit-crowded', message: `Sheet ${number}: ${text}`, refs })
      )
  )
  expect(said.length).toBeGreaterThan(0)
  expect(said.filter((s) => !found.includes(s))).toEqual([])
}

describe('sheets with wires in every direction', () => {
  it.each([1, 2, 3, 4, 5, 6])('joins nothing that is apart, and names what does not fit (%i)', (seed) => {
    const { doc, catalog } = crowd(seed)
    const result = layoutCircuit(doc, catalog)
    expectSound(result, doc)
    expectOneFindingEach(result, doc)
    for (const sheet of result.sheets) {
      const says = (what: string): boolean => sheet.crowded.some((c) => c.includes(what))
      const named = new Set(
        doc.wires.filter((w) => says(w.ends.map((e) => wireEndName(doc, e)).join(' – '))).map((w) => `wire:${w.id}`)
      )
      const texts = sheet.texts.filter((t) => !named.has(t.of) && !says(`splice ${t.text} where`))
      expect(collisions({ ...sheet, texts })).toEqual([])
    }
  })
})

describe('sheets with units on top of each other', () => {
  it.each([1, 2, 3, 4])('never joins two terminals, and names every wire it leaves out (%i)', (seed) => {
    const { doc, catalog } = crowd(seed, true)
    const result = layoutCircuit(doc, catalog)
    expectTrue(result, doc)
    expectOneFindingEach(result, doc)
    // Only the wires of shared places are missing, and enough others are there to say something.
    expect(result.notDrawn.map((n) => n.wireId)).toEqual(toSharedPlaces(result, doc))
    expect(result.notDrawn.length).toBeGreaterThan(30)
    expect(doc.wires.length - result.notDrawn.length).toBeGreaterThan(30)
  })
})

describe('wireEndName', () => {
  it('names a terminal, a splice, an end mark and a shield', () => {
    const { doc } = circuitFixture()
    doc.freeTerminals = [{ id: 'T1', designator: 'T1', kind: 'ring', landsOn: 'M6 GND' }]
    expect(wireEndName(doc, { type: 'cavity', cavityId: 'cav-K1-A1' })).toBe('K1:A1')
    expect(wireEndName(doc, { type: 'splice', spliceId: 'splice-XM1' })).toBe('XM1')
    expect(wireEndName(doc, { type: 'freeTerminal', terminalId: 'T1' })).toBe('T1')
    expect(wireEndName(doc, { type: 'shield', cableId: 'cable-CBL1', end: 'a' })).toBe('CBL1 shield a')
    expect(wireEndName(doc, { type: 'shield', cableId: 'cable-CBL1', end: 'b' })).toBe('CBL1 shield b')
    expect(wireEndName(doc, { type: 'cavity', cavityId: 'gone' })).toBe('?')
  })
})

describe('circuitEmptyReason', () => {
  it('says what to do about a schematic without a place, to a person at the window and to a command line or an agent', () => {
    for (const doc of [circuitFixture().doc, emptyDocument()]) {
      expect(circuitEmptyReason(doc)).toBe('Nothing is placed yet. Press Generate in Document Properties.')
      expect(circuitEmptyReason(doc, 'command')).toBe('Nothing is placed yet. Run the circuit-generate operation.')
    }
    expect(circuitEmptyReason(generated().doc)).toBeNull()
    expect(circuitEmptyReason(generated().doc, 'command')).toBeNull()
  })

  it('has something to draw without a connector, if something is placed', () => {
    const doc = emptyDocument()
    doc.splices = ['s1', 's2'].map((id) => ({ id, designator: id.toUpperCase(), kind: 'butt' }))
    doc.wires.push({
      id: 'w1',
      ends: [{ type: 'splice', spliceId: 's1' }, { type: 'splice', spliceId: 's2' }],
      color: { base: 'BU' },
      gauge: { value: 1, unit: 'mm2' }
    })
    doc.circuit = {
      rails: [],
      sheets: [{ id: 'sheet-1' }],
      placements: doc.splices.map((s, i) => ({ ownerId: s.id, unit: 'self', sheetId: 'sheet-1', column: 2 * i, row: 0 }))
    }
    expect(circuitEmptyReason(doc)).toBeNull()
    const { sheets, notDrawn } = layoutCircuit(doc)
    expect(notDrawn).toEqual([])
    expect(sheets).toHaveLength(1)
  })
})
