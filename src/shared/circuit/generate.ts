import type { HarnessDocument, Id, UnitPlacement } from '../model/schema'
import { CELL_COLUMNS, CELL_ROWS } from '../model/circuitLayout'
import { natCompare } from '../model/anchors'
import { newId } from '../model/ids'
import type { CircuitRole } from '../parts/librarySchema'
import { unitName, type CircuitEdit } from './edit'
import type { CircuitUnits, ResolvedUnit, UnitPin } from './units'
import { unplacedUnits } from './wires'

/**
 * Generate: proposes cells for the wired units that have none. It only adds.
 * The order of everything comes from designators, unit and pin order, never
 * from ids or from the order of the document's arrays.
 */

/** A path takes the first of these that any of its units has. */
const PATH_ROLES: CircuitRole[] = ['safety', 'input', 'output', 'supply', 'other']
/** The order of the sheet groups. */
const SHEET_ROLES: CircuitRole[] = ['supply', 'safety', 'input', 'output', 'other']
const TITLES: Record<CircuitRole, string> = {
  supply: 'Supply',
  safety: 'Safety',
  input: 'Inputs',
  output: 'Outputs',
  other: 'Other'
}
/** A splice with this many wires is probably a rail. */
const LIKELY_RAIL_WIRES = 5

interface Group {
  role: CircuitRole
  module: string // the PLC module's designator; empty outside inputs and outputs
  index: number // the module unit's place in its device
  title: string
}

const byGroup = (a: Group, b: Group): number =>
  SHEET_ROLES.indexOf(a.role) - SHEET_ROLES.indexOf(b.role) || natCompare(a.module, b.module)

interface Link {
  unit: ResolvedUnit
  pin: UnitPin
}

/** What each pin is wired to: other units' pins in a fixed order, and whether a top rail. */
function connections(doc: HarnessDocument, units: CircuitUnits) {
  const links = new Map<UnitPin, Link[]>()
  const onTopRail = new Set<UnitPin>()
  for (const wire of doc.wires) {
    const [a, b] = wire.ends.map((ep) => units.at(ep))
    for (const [from, to] of [
      [a, b],
      [b, a]
    ]) {
      if (!from || !to || !('unit' in from)) continue
      if ('rail' in to) {
        if (to.rail.side === 'top') onTopRail.add(from.pin)
        continue
      }
      const list = links.get(from.pin) ?? []
      list.push(to)
      links.set(from.pin, list)
    }
  }
  for (const list of links.values())
    list.sort(
      (x, y) =>
        natCompare(x.unit.designator, y.unit.designator) ||
        x.unit.index - y.unit.index ||
        x.unit.pins.indexOf(x.pin) - y.unit.pins.indexOf(y.pin)
    )
  return { links, onTopRail }
}

const up = (p: UnitPin): boolean => p.dir === 'up' || p.dir === 'any'
const down = (p: UnitPin): boolean => p.dir === 'down' || p.dir === 'any'
const isPoint = (u: ResolvedUnit): boolean =>
  u.symbol === 'junction' || u.symbol === 'endmark' || u.symbol === 'shield'
const fits = (u: ResolvedUnit): boolean => u.cols <= CELL_COLUMNS && u.rows <= CELL_ROWS

/** Chains of units to stack in one column, in the order they are started. */
function buildPaths(candidates: ResolvedUnit[], links: Map<UnitPin, Link[]>, onTopRail: Set<UnitPin>): ResolvedUnit[][] {
  const candidate = new Set(candidates)
  const below = (u: ResolvedUnit): ResolvedUnit[] =>
    u.pins
      .filter(down)
      .flatMap((p) => links.get(p) ?? [])
      .filter((q) => up(q.pin) && q.unit !== u)
      .map((q) => q.unit)
  const fed = new Set(candidates.flatMap(below))
  const starts = [
    ...candidates.filter((u) => u.pins.some((p) => up(p) && onTopRail.has(p))),
    ...candidates.filter((u) => u.symbol === 'box' || !fed.has(u)),
    ...candidates
  ]

  const used = new Set<ResolvedUnit>()
  const paths: ResolvedUnit[][] = []
  for (const start of starts) {
    if (used.has(start)) continue
    used.add(start)
    const path = [start]
    let rows = start.rows
    // A start too big for a sheet takes nothing with it.
    let next: ResolvedUnit | undefined = start
    while (fits(start) && next) {
      next = below(next).find((u) => candidate.has(u) && !used.has(u) && u.symbol !== 'box')
      if (!next || rows + next.rows > CELL_ROWS) break
      used.add(next)
      path.push(next)
      rows += next.rows
    }
    paths.push(path)
  }
  return paths
}

/** A group from the roles of these units. */
function roleGroup(path: ResolvedUnit[]): Group {
  const role = PATH_ROLES.find((r) => path.some((u) => u.role === r)) ?? 'other'
  const module = role === 'input' || role === 'output' ? path.find((u) => u.role === role)! : undefined
  return {
    role,
    module: module?.designator ?? '',
    index: module?.index ?? 0,
    title: module ? `${TITLES[role]} ${module.designator}` : TITLES[role]
  }
}

/**
 * Junctions, end marks and shields have no role of their own: the group of the
 * first device their wires reach, or undefined if they reach none.
 */
function reachedGroup(
  path: ResolvedUnit[],
  pathOf: Map<ResolvedUnit, ResolvedUnit[]>,
  links: Map<UnitPin, Link[]>,
  seen: Set<ResolvedUnit>
): Group | undefined {
  for (const u of path) seen.add(u)
  for (const pin of path.flatMap((u) => u.pins))
    for (const { unit } of links.get(pin) ?? []) {
      if (seen.has(unit)) continue
      const other = pathOf.get(unit) ?? [unit]
      const group = other.every(isPoint) ? reachedGroup(other, pathOf, links, seen) : roleGroup(other)
      if (group) return group
    }
  return undefined
}

/** The sheet group of a path, or of a stack of placed units. */
function groupOf(path: ResolvedUnit[], pathOf: Map<ResolvedUnit, ResolvedUnit[]>, links: Map<UnitPin, Link[]>): Group {
  const reached = path.every(isPoint) ? reachedGroup(path, pathOf, links, new Set()) : undefined
  if (!reached) return roleGroup(path)
  // Channel order is the module's, so a path that only follows one goes last.
  // Other groups keep the order the paths were started in.
  const channels = reached.role === 'input' || reached.role === 'output'
  return channels ? { ...reached, index: Number.MAX_SAFE_INTEGER } : reached
}

/**
 * A sheet's placed units in stacks: those that share a column, directly or
 * through a wide unit, each stack from the top down.
 */
function stacks(here: UnitPlacement[], units: CircuitUnits): ResolvedUnit[][] {
  const found: { unit: ResolvedUnit; column: number; row: number }[] = []
  for (const { ownerId, unit: key, column, row } of here) {
    const unit = units.get(ownerId, key)
    if (unit) found.push({ unit, column, row })
  }
  const out: (typeof found)[] = []
  let end = 0 // the first column right of the current stack
  for (const p of found.sort((a, b) => a.column - b.column)) {
    if (!out.length || p.column >= end) out.push([])
    out[out.length - 1].push(p)
    end = Math.max(end, p.column + p.unit.cols)
  }
  return out.map((stack) => stack.sort((a, b) => a.row - b.row || a.column - b.column).map((p) => p.unit))
}

interface Sheet {
  id: Id
  title: string | undefined // of the group it belongs to
  taken: Set<number> // columns with something in them
}

/** The leftmost column of `width` free ones, or undefined. */
function freeRun(taken: Set<number>, width: number): number | undefined {
  for (let column = 0; column + width <= CELL_COLUMNS; column++)
    if (Array.from({ length: width }, (_, i) => column + i).every((c) => !taken.has(c))) return column
  return undefined
}

/** `No rails are named.` and the splices that look like one. */
function railHint(doc: HarnessDocument): string {
  const likely = doc.splices
    .map((s) => ({
      name: s.designator,
      wires: doc.wires.filter((w) => w.ends.some((e) => e.type === 'splice' && e.spliceId === s.id)).length
    }))
    .filter((s) => s.wires >= LIKELY_RAIL_WIRES)
    .sort((a, b) => b.wires - a.wires || natCompare(a.name, b.name))
  const list = likely.map((s) => `${s.name} (${s.wires} wires)`).join(', ')
  return `No rails are named.${list ? ` Likely rails: ${list}.` : ''}`
}

/**
 * Why Generate must wait, or null. A folder that is set but has no records is one
 * that is not mounted or not listed yet: every device would become a plain box, and
 * stay one when the folder is back. With no folder set, boxes are what the user gets.
 */
export function generateBlocked(library: { dir: string | null; parts: readonly unknown[] }): string | null {
  return library.dir && !library.parts.length
    ? 'The parts library folder is empty or not loaded yet, so symbols are unknown.'
    : null
}

export function planGenerate(doc: HarnessDocument, units: CircuitUnits): CircuitEdit {
  const stored = doc.circuit?.placements ?? []
  const partNumber = new Map(doc.connectors.map((c) => [c.id, c.housing?.partNumber]))
  const designator = new Map(doc.connectors.map((c) => [c.id, c.designator]))
  const described = (ownerId: Id): string => `(${partNumber.get(ownerId) ?? 'no part number'})`

  const lost = stored
    .filter((p) => designator.has(p.ownerId) && !units.unclear.has(p.ownerId) && !units.get(p.ownerId, p.unit))
    .map((p) => ({ ownerId: p.ownerId, designator: designator.get(p.ownerId)!, unit: p.unit }))
    .sort((a, b) => natCompare(a.designator, b.designator) || natCompare(a.unit, b.unit))
  if (lost.length) {
    const names = lost.map((l) => `${unitName(l.designator, l.unit)} ${described(l.ownerId)}`).join(', ')
    const devices = [...new Set(lost.map((l) => l.designator))].join(', ')
    return {
      error: `Generate stopped: the library no longer describes ${names}. Restore the record, or unplace ${devices} first.`
    }
  }

  const { links, onTopRail } = connections(doc, units)
  const paths = buildPaths(unplacedUnits(doc, units), links, onTopRail)
  const pathOf = new Map(paths.flatMap((path) => path.map((u): [ResolvedUnit, ResolvedUnit[]] => [u, path])))
  const grouped = paths
    .map((path) => ({ path, group: groupOf(path, pathOf, links) }))
    .sort((a, b) => byGroup(a.group, b.group) || a.group.index - b.group.index)

  // The sheets as they are: whose they are, and which columns are in use.
  const sheets: Sheet[] = (doc.circuit?.sheets ?? []).map(({ id, title }) => {
    const here = stored.filter((p) => p.sheetId === id)
    // Each unit votes for the group of its stack.
    const count = new Map<string, { group: Group; units: number }>()
    for (const stack of stacks(here, units)) {
      const group = groupOf(stack, pathOf, links)
      const entry = count.get(group.title) ?? { group, units: 0 }
      entry.units += stack.length
      count.set(group.title, entry)
    }
    const [most] = [...count.values()].sort((a, b) => b.units - a.units || byGroup(a.group, b.group))
    // A placement that does not resolve still keeps its cell.
    const taken = new Set(
      here.flatMap((p) => Array.from({ length: units.get(p.ownerId, p.unit)?.cols ?? 1 }, (_, i) => p.column + i))
    )
    // An empty sheet titled as a group is that group's, so it gets filled again.
    return { id, title: here.length ? most?.group.title : title, taken }
  })

  const placements: UnitPlacement[] = []
  const added: { id: Id; title: string }[] = []
  const tooBig: ResolvedUnit[] = []
  const boxes: ResolvedUnit[] = []
  for (const { path, group } of grouped) {
    if (!path.every(fits)) {
      tooBig.push(...path)
      continue
    }
    const width = Math.max(...path.map((u) => u.cols))
    let sheet = sheets.find((s) => s.title === group.title && freeRun(s.taken, width) !== undefined)
    if (!sheet) {
      sheet = { id: newId(), title: group.title, taken: new Set() }
      sheets.push(sheet)
      added.push({ id: sheet.id, title: group.title })
    }
    const column = freeRun(sheet.taken, width)!
    for (let i = 0; i < width; i++) sheet.taken.add(column + i)
    let row = 0
    for (const u of path) {
      placements.push({ ownerId: u.ownerId, unit: u.key, sheetId: sheet.id, column, row })
      row += u.rows
      // Only a part with no symbol gives a box under this key.
      if (u.symbol === 'box' && u.key === 'device') boxes.push(u)
    }
  }

  const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
  const list = (items: ResolvedUnit[], name: (u: ResolvedUnit) => string): string =>
    [...items].sort((a, b) => natCompare(a.designator, b.designator)).map(name).join(', ')
  const summary = [
    placements.length
      ? `Placed ${count(placements.length, 'unit')}, ${count(added.length, 'new sheet')}.`
      : 'Nothing to place.',
    tooBig.length && `Not placed, too big for a sheet: ${list(tooBig, (u) => unitName(u.designator, u.key))}.`,
    boxes.length && `Boxes: ${list(boxes, (u) => `${u.designator} ${described(u.ownerId)}`)}.`,
    !doc.circuit?.rails.length && railHint(doc)
  ]
    .filter(Boolean)
    .join(' ')

  if (!placements.length) return { summary }
  return {
    summary,
    apply: (d) => {
      const layout = (d.circuit ??= { rails: [], sheets: [], placements: [] })
      layout.sheets.push(...added.map((s) => ({ ...s })))
      layout.placements.push(...placements.map((p) => ({ ...p })))
    }
  }
}
