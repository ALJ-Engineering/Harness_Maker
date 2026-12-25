import type { DrawingType, HarnessDocument, Id, Rail, UnitPlacement } from '../model/schema'
import { CELL_COLUMNS, CELL_ROWS } from '../model/circuitLayout'
import { newId } from '../model/ids'
import { unitName, type CircuitUnits, type ResolvedUnit } from './units'
import { effectivePlacements } from './wires'

/**
 * The edits of a stored PLC-schematic layout, shared by the command line, the
 * agent tools and the app. A plan validates everything against the document it
 * is given and changes nothing; `apply` then writes it. Sheets are counted
 * from 1, columns and rows from 0.
 */

/** No `apply` = nothing to change: the store adds no undo step. */
export type CircuitEdit = { error: string } | { apply?: (d: HarnessDocument) => void; summary: string }

/** The designator of whatever can own a unit, or undefined for an unknown id. */
export function ownerName(doc: HarnessDocument, id: Id): string | undefined {
  return (
    [...doc.connectors, ...doc.splices, ...doc.freeTerminals].find((e) => e.id === id)?.designator ??
    doc.cables.find((c) => c.id === id)?.name
  )
}

const layoutOf = (d: HarnessDocument) => (d.circuit ??= { rails: [], sheets: [], placements: [] })

export function planDrawingType(doc: HarnessDocument, type: DrawingType): CircuitEdit {
  const summary = `Drawing type is ${type}.`
  if ((doc.drawing.type ?? 'formboard') === type) return { summary }
  return {
    summary,
    apply: (d) => {
      // Absent means formboard, so switching back leaves no trace in the file.
      if (type === 'formboard') delete d.drawing.type
      else d.drawing.type = type
    }
  }
}

export function planRail(
  doc: HarnessDocument,
  r: { name: string; side?: 'top' | 'bottom'; spliceIds: Id[] }
): CircuitEdit {
  const name = r.name.trim()
  return setRail(doc, (doc.circuit?.rails ?? []).findIndex((x) => x.name.trim() === name), { ...r, name })
}

const RAIL_GONE = { error: 'This rail is no longer there.' }

/** Changes the rail with this id, its name too, and leaves the rest of it as it is. No splices remove it. */
export function planRailChange(doc: HarnessDocument, id: Id, change: Partial<Omit<Rail, 'id'>>): CircuitEdit {
  const rails = doc.circuit?.rails ?? []
  const at = rails.findIndex((r) => r.id === id)
  if (at < 0) return RAIL_GONE
  const name = (change.name ?? rails[at].name).trim()
  if (change.name !== undefined && rails.some((r, i) => i !== at && r.name.trim() === name))
    return { error: `There is already a rail named ${name}.` }
  return setRail(doc, at, { ...rails[at], ...change, name })
}

/** Swaps a rail with the one before (-1) or after (1) it on its side of the sheets. */
export function planMoveRail(doc: HarnessDocument, id: Id, by: -1 | 1): CircuitEdit {
  const rails = doc.circuit?.rails ?? []
  const at = rails.findIndex((r) => r.id === id)
  if (at < 0) return RAIL_GONE
  let to = at + by
  while (rails[to] && rails[to].side !== rails[at].side) to += by
  if (!rails[to]) return { summary: `Rail ${rails[at].name} is already ${by < 0 ? 'first' : 'last'} on its side.` }
  return {
    summary: `Moved rail ${rails[at].name} ${by < 0 ? 'up' : 'down'}.`,
    apply: (d) => {
      const list = layoutOf(d).rails
      ;[list[at], list[to]] = [list[to], list[at]]
    }
  }
}

/** Writes the rail at index `at`, or a new one for -1. `name` is trimmed. */
function setRail(
  doc: HarnessDocument,
  at: number,
  r: { name: string; side?: 'top' | 'bottom'; spliceIds: Id[] }
): CircuitEdit {
  const { name } = r
  if (!name) return { error: 'A rail needs a name.' }
  const rails = doc.circuit?.rails ?? []

  const designator = new Map(doc.splices.map((s) => [s.id, s.designator]))
  const seen = new Set<Id>()
  for (const id of r.spliceIds) {
    const splice = designator.get(id)
    if (splice === undefined) return { error: `No splice has the id ${id}.` }
    if (seen.has(id)) return { error: `${splice} is listed twice.` }
    seen.add(id)
    const other = rails.find((x, i) => i !== at && x.spliceIds.includes(id))
    if (other) return { error: `${splice} is already in rail ${other.name}. Take it out of that rail first.` }
  }

  if (!r.spliceIds.length) {
    if (at < 0)
      return { error: `There is no rail named ${name} (rails: ${rails.map((x) => x.name).join(', ') || 'none'}).` }
    return { summary: `Removed rail ${name}.`, apply: (d) => void layoutOf(d).rails.splice(at, 1) }
  }

  const old = rails[at]
  const rail = { id: old?.id ?? newId(), name, side: r.side ?? old?.side ?? 'top', spliceIds: [...r.spliceIds] }
  const summary = `Rail ${name} (${rail.side}): ${rail.spliceIds.map((id) => designator.get(id)).join(', ')}.`
  if (old && old.name === name && old.side === rail.side && old.spliceIds.join() === rail.spliceIds.join())
    return { summary }
  return {
    summary,
    apply: (d) => {
      const list = layoutOf(d).rails
      list[at < 0 ? list.length : at] = rail
    }
  }
}

export function planPlace(
  doc: HarnessDocument,
  units: CircuitUnits,
  p: { ownerId: Id; unit: string; sheet: number; column: number; row: number }
): CircuitEdit {
  const owner = ownerName(doc, p.ownerId)
  if (owner === undefined) return { error: `Nothing has the id ${p.ownerId}.` }
  const rail = doc.circuit?.rails.find((r) => r.spliceIds.includes(p.ownerId))
  if (rail) return { error: `${owner} is in rail ${rail.name}, so it has no cell of its own.` }
  if (units.unclear.has(p.ownerId))
    return { error: `${owner} has no place, as something else has the same id (${p.ownerId}). Each needs an id of its own in the file.` }
  const unit = units.get(p.ownerId, p.unit)
  if (!unit) return { error: `${owner} has no unit ${p.unit}.` }
  const name = unitName(owner, p.unit)

  const sheets = doc.circuit?.sheets ?? []
  const next = sheets.length + 1
  if (!Number.isInteger(p.sheet) || p.sheet < 1 || p.sheet > next)
    return { error: `Sheet must be 1 to ${next}; ${next} adds a sheet.` }
  if (unit.cols > CELL_COLUMNS || unit.rows > CELL_ROWS)
    return { error: `${name} is too big for a sheet. Divide it into several units in its library record.` }
  const inside = (v: number, size: number, count: number): boolean => Number.isInteger(v) && v >= 0 && v + size <= count
  if (!inside(p.column, unit.cols, CELL_COLUMNS) || !inside(p.row, unit.rows, CELL_ROWS)) {
    const size = [unit.cols > 1 && `${unit.cols} columns`, unit.rows > 1 && `${unit.rows} rows`].filter(Boolean)
    let where = size.length ? `it takes ${size.join(' and ')}, so it can start in columns` : 'columns are'
    // The cell may be there, but not those the unit needs beside or under it.
    const short = [
      p.column + unit.cols > CELL_COLUMNS
        ? `${unit.cols} columns wide, and the row has ${CELL_COLUMNS - p.column} left`
        : '',
      p.row + unit.rows > CELL_ROWS
        ? `${unit.rows} rows high, and the column has ${CELL_ROWS - p.row} left`
        : ''
    ].filter(Boolean)
    if (short.length && inside(p.column, 1, CELL_COLUMNS) && inside(p.row, 1, CELL_ROWS))
      where = `it is ${short.join('; it is ')}. It can start in columns`
    return {
      error: `${name} does not fit there: ${where} 0 to ${CELL_COLUMNS - unit.cols} and rows 0 to ${CELL_ROWS - unit.rows}.`
    }
  }

  const sheetId = sheets[p.sheet - 1]?.id ?? newId()
  const same = (q: UnitPlacement): boolean => q.ownerId === p.ownerId && q.unit === p.unit
  const taken = effectivePlacements(doc, units).find((q) => {
    if (same(q) || q.sheetId !== sheetId) return false
    const there: ResolvedUnit = units.get(q.ownerId, q.unit)!
    return (
      p.column < q.column + there.cols &&
      q.column < p.column + unit.cols &&
      p.row < q.row + there.rows &&
      q.row < p.row + unit.rows
    )
  })
  if (taken) {
    const there = units.get(taken.ownerId, taken.unit)!
    const cells = (what: string, from: number, size: number): string =>
      size > 1 ? `${what}s ${from} to ${from + size - 1}` : `${what} ${from}`
    const more = `: it takes ${cells('column', taken.column, there.cols)} and ${cells('row', taken.row, there.rows)}`
    return {
      error: `${unitName(there.designator, there.key)} is already there${there.cols > 1 || there.rows > 1 ? more : ''}.`
    }
  }

  const summary = `Placed ${name} on sheet ${p.sheet}${p.sheet === next ? ' (new)' : ''}, column ${p.column}, row ${p.row}.`
  const placement = { ownerId: p.ownerId, unit: p.unit, sheetId, column: p.column, row: p.row }
  const old = doc.circuit?.placements.find(same)
  if (old && old.sheetId === sheetId && old.column === p.column && old.row === p.row) return { summary }
  return {
    summary,
    apply: (d) => {
      const layout = layoutOf(d)
      if (p.sheet === next) layout.sheets.push({ id: sheetId })
      const at = layout.placements.findIndex(same)
      layout.placements[at < 0 ? layout.placements.length : at] = placement
    }
  }
}

/** `'all'` takes the sheets too and keeps the rails. */
export function planUnplace(doc: HarnessDocument, what: 'all' | { ownerId: Id; unit?: string }): CircuitEdit {
  if (what === 'all') {
    if (!doc.circuit?.sheets.length && !doc.circuit?.placements.length)
      return { summary: 'No unit is placed, and there are no sheets.' }
    return {
      summary: 'Removed every placement and sheet.',
      apply: (d) => {
        const layout = layoutOf(d)
        layout.sheets = []
        layout.placements = []
      }
    }
  }

  const owner = ownerName(doc, what.ownerId)
  if (owner === undefined) return { error: `Nothing has the id ${what.ownerId}.` }
  const name = what.unit === undefined ? owner : unitName(owner, what.unit)
  const goes = (p: UnitPlacement): boolean =>
    p.ownerId === what.ownerId && (what.unit === undefined || p.unit === what.unit)
  if (!doc.circuit?.placements.some(goes)) return { summary: `${name} is not placed.` }
  return {
    summary: `Unplaced ${name}.`,
    apply: (d) => {
      const layout = layoutOf(d)
      layout.placements = layout.placements.filter((p) => !goes(p))
    }
  }
}

export function planSheet(
  doc: HarnessDocument,
  sheet: number,
  e: { title?: string; moveTo?: number; remove?: boolean }
): CircuitEdit {
  const sheets = doc.circuit?.sheets ?? []
  const old = sheets[sheet - 1]
  if (!old)
    return { error: `There is no sheet ${sheet} (sheets: ${sheets.length > 1 ? `1 to ${sheets.length}` : sheets.length || 'none'}).` }

  if (e.remove) {
    if (e.title !== undefined || e.moveTo !== undefined)
      return { error: 'A removed sheet takes no title or new place.' }
    if (doc.circuit!.placements.some((p) => p.sheetId === old.id))
      return { error: `Sheet ${sheet} is not empty. Unplace its units first.` }
    return { summary: `Removed sheet ${sheet}.`, apply: (d) => void layoutOf(d).sheets.splice(sheet - 1, 1) }
  }

  const to = e.moveTo ?? sheet
  if (!Number.isInteger(to) || to < 1 || to > sheets.length)
    return { error: `A sheet can only move to 1 to ${sheets.length}.` }
  const title = e.title === undefined ? old.title : e.title.trim() || undefined
  const called = title ? `: ${title}` : e.title === undefined ? '' : ', without a title'
  const summary = `Sheet ${sheet}${to === sheet ? '' : ` is now sheet ${to}`}${called}.`
  if (to === sheet && title === old.title) return { summary }
  return {
    summary,
    apply: (d) => {
      const list = layoutOf(d).sheets
      const [moved] = list.splice(sheet - 1, 1)
      if (title === undefined) delete moved.title
      else moved.title = title
      list.splice(to - 1, 0, moved)
    }
  }
}
