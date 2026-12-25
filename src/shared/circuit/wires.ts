import type { HarnessDocument, Id, UnitPlacement } from '../model/schema'
import { CELL_COLUMNS } from '../model/circuitLayout'
import { endpointHandleId } from '../model/endpoints'
import type { CircuitUnits, ResolvedUnit } from './units'

/** How each wire appears on the PLC schematic. Computed from where its ends land. */
export type WireClass = 'rail' | 'same-sheet' | 'cross-sheet' | 'rail-link' | 'not-drawn'

/**
 * The placements to draw: the stored ones that name a unit that exists. A device
 * whose record is missing, with none of those, is drawn as its one box in the
 * cell of its first stored unit. The document is never written.
 */
export function effectivePlacements(doc: HarnessDocument, units: CircuitUnits): UnitPlacement[] {
  const sheetNumber = new Map((doc.circuit?.sheets ?? []).map((s, i) => [s.id, i]))
  const stored = (doc.circuit?.placements ?? []).filter((p) => sheetNumber.has(p.sheetId))
  const resolves = (p: UnitPlacement): boolean => units.get(p.ownerId, p.unit) !== undefined
  const out = stored.filter(resolves)

  const missing = new Set(units.missingRecords.map((m) => m.ownerId))
  for (const conn of doc.connectors) {
    // No part number is no record either.
    if (conn.housing?.partNumber && !missing.has(conn.id)) continue
    const own = stored.filter((p) => p.ownerId === conn.id)
    const box = units.get(conn.id, 'device')
    if (!box || own.length === 0 || own.some(resolves)) continue
    const [first] = own.sort(
      (a, b) => sheetNumber.get(a.sheetId)! - sheetNumber.get(b.sheetId)! || a.column - b.column || a.row - b.row
    )
    out.push({
      ownerId: conn.id,
      unit: 'device',
      sheetId: first.sheetId,
      column: Math.max(0, Math.min(first.column, CELL_COLUMNS - box.cols)),
      row: first.row
    })
  }
  return out
}

/** The units with a wire and no cell, in the order of `units.list`. */
export function unplacedUnits(doc: HarnessDocument, units: CircuitUnits): ResolvedUnit[] {
  const placed = new Set(effectivePlacements(doc, units).map((p) => units.get(p.ownerId, p.unit)))
  const wired = new Set(doc.wires.flatMap((w) => w.ends.map(endpointHandleId)))
  return units.list.filter(
    (u) => !placed.has(u) && u.pins.some((p) => p.endpoint && wired.has(endpointHandleId(p.endpoint)))
  )
}

/** Every wire's class, in document order. */
export function classifyWires(doc: HarnessDocument, units: CircuitUnits): Map<Id, WireClass> {
  const sheetOf = new Map(effectivePlacements(doc, units).map((p) => [units.get(p.ownerId, p.unit)!, p.sheetId]))
  return new Map(
    doc.wires.map((wire): [Id, WireClass] => {
      // Where each drawn end is: its sheet, or null on a rail. Undrawn ends are left out.
      const drawn = wire.ends.flatMap((ep) => {
        const hit = units.at(ep)
        if (!hit) return []
        if ('rail' in hit) return [null]
        const sheet = sheetOf.get(hit.unit)
        return sheet === undefined ? [] : [sheet]
      })
      if (drawn.length < 2) return [wire.id, 'not-drawn']
      const [a, b] = drawn
      if (a === null || b === null) return [wire.id, a === b ? 'rail-link' : 'rail']
      return [wire.id, a === b ? 'same-sheet' : 'cross-sheet']
    })
  )
}
