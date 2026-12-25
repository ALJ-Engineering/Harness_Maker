import type { Endpoint, HarnessDocument, Id, Rail, Vec2, Wire } from '../model/schema'
import { CELLS_X, CELLS_Y, COL_W, ROW_H } from './grid'
import type { CircuitUnits, ResolvedUnit, UnitPin } from './units'
import type { WireClass } from './wires'

/** What the sheets share: where every unit is, and what wires and terminals are called. */

/** A placed unit. */
export interface Place {
  unit: ResolvedUnit
  sheet: number
  column: number
  row: number
}

/** What every sheet needs to know about the whole. */
export interface Whole {
  doc: HarnessDocument
  units: CircuitUnits
  classes: Map<Id, WireClass>
  places: Map<ResolvedUnit, Place>
  /** By sheet index: the rails its wires land on, those with a line first. */
  rails: { drawn: { rail: Rail; y: number }[]; left: Rail[] }[]
  name(ep: Endpoint): string
  title(wire: Wire): string // both ends, for a message
  label(wire: Wire): string
  /** As wide as most labels of that gauge, so that a colour alone moves nothing else. */
  usual(wire: Wire): string
  core(wire: Wire): string | null
}

export const cellCorner = (column: number, row: number): Vec2 => ({ x: CELLS_X + column * COL_W, y: CELLS_Y + row * ROW_H })
export const refOf = (place: Place, pin?: UnitPin): string =>
  `${place.sheet}.${place.column + (pin ? Math.floor(pin.x / COL_W) : 0)}`

/** Where a wire end is: on a placed unit's pin, or on a rail. */
export function endOf(all: Whole, ep: Endpoint): { place: Place; pin: UnitPin } | { rail: Rail } | null {
  const hit = all.units.at(ep)
  if (!hit || 'rail' in hit) return hit
  const place = all.places.get(hit.unit)
  return place ? { place, pin: hit.pin } : null
}
