import type { Cavity, Connector, Endpoint, HarnessDocument, Id, Rail } from '../model/schema'
import { natCompare, sortedCavities } from '../model/anchors'
import { endpointHandleId } from '../model/endpoints'
import type { CircuitRole, LibraryCircuitUnit, LibraryPart } from '../parts/librarySchema'
import { bodiesWithOneId } from './sameIds'
import { SYMBOL_PINS, type PinDir, type SymbolName } from './symbols/pins'

/**
 * The drawable units of a harness: each device cut up as its library record
 * says, plus the junctions, end marks and shields that are not in a device.
 * Computed from the document and the library; nothing here is stored.
 */

/** `LibraryCatalog` fits. */
export interface CircuitCatalog {
  part(partNumber: string): LibraryPart | undefined
}

export type UnitSymbol = SymbolName | 'junction' | 'endmark' | 'shield'

export interface UnitPin {
  key: string // the symbol's pin name; for a box, the cavity id
  label: string // printed beside the pin
  endpoint: Endpoint | null // null: the record names a cavity the document does not have
  x: number // mm from the unit's first cell
  y: number
  dir: PinDir
}

export interface ResolvedUnit {
  ownerId: Id
  key: string
  designator: string
  symbol: UnitSymbol
  role: CircuitRole
  index: number // order within its device
  cols: number
  rows: number
  pins: UnitPin[]
}

export interface CircuitUnits {
  list: ResolvedUnit[] // natural order: designator, then index
  get(ownerId: Id, key: string): ResolvedUnit | undefined
  at(ep: Endpoint): { unit: ResolvedUnit; pin: UnitPin } | { rail: Rail; spliceId: Id } | null
  /** The ids that two owners have. They have no units here: a placement could be of either. */
  unclear: Set<Id>
  /** Connectors with a part number the library has no record for. */
  missingRecords: { ownerId: Id; designator: string; partNumber: string }[]
}

/** What an operation calls a unit: `K1.coil`. A splice or free terminal is its designator alone. */
export function unitName(designator: string, key: string): string {
  return key === 'self' ? designator : `${designator}.${key}`
}

/** What the sheets and the findings call it. A shield is as at the end of its wire: `CBL1 shield a`. */
export const unitTitle = ({ designator, key, symbol }: ResolvedUnit): string =>
  symbol === 'shield' ? `${designator} ${key.replace(':', ' ')}` : unitName(designator, key)

const CELL_W = 40
const CELL_H = 37.5
/** Where the one, two or three top or bottom pins of a box column sit. */
const BOX_COLUMN_X = [[20], [7.5, 32.5], [7.5, 20, 32.5]]
/** Where the left or right pins of a box row sit. */
const BOX_SIDE_Y = [10, 15, 20, 25]
/** How far a side pin is in from the box's edge. */
const BOX_SIDE_INSET = 5

type Terminal = Pick<UnitPin, 'key' | 'label' | 'endpoint'>
type Box = Pick<ResolvedUnit, 'cols' | 'rows' | 'pins'>

/** A box holding the given terminals on each side, as wide and tall as they need. */
function box(top: Terminal[], bottom: Terminal[], left: Terminal[] = [], right: Terminal[] = []): Box {
  const cols = Math.max(1, Math.ceil(Math.max(top.length, bottom.length) / 3))
  const rows = Math.max(1, Math.ceil(Math.max(left.length, right.length) / BOX_SIDE_Y.length))
  const across = (list: Terminal[], y: number, dir: PinDir): UnitPin[] =>
    list.map((t, i) => {
      const column = Math.floor(i / 3)
      const xs = BOX_COLUMN_X[Math.min(3, list.length - column * 3) - 1]
      return { ...t, x: column * CELL_W + xs[i % 3], y, dir }
    })
  const down = (list: Terminal[], x: number, dir: PinDir): UnitPin[] =>
    list.map((t, i) => {
      const row = Math.floor(i / BOX_SIDE_Y.length)
      return { ...t, x, y: row * CELL_H + BOX_SIDE_Y[i % BOX_SIDE_Y.length], dir }
    })
  return {
    cols,
    rows,
    pins: [
      ...across(top, 7.5, 'up'),
      ...across(bottom, (rows - 1) * CELL_H + 30, 'down'),
      ...down(left, BOX_SIDE_INSET, 'left'),
      ...down(right, cols * CELL_W - BOX_SIDE_INSET, 'right')
    ]
  }
}

const cavityTerminal = (c: Cavity): Terminal => ({
  key: c.id,
  label: c.position,
  endpoint: { type: 'cavity', cavityId: c.id }
})

/** A box of whole cavities: half on top, the rest below. */
function cavityBox(cavities: Cavity[]): Box {
  const terminals = cavities.map(cavityTerminal)
  const half = Math.ceil(terminals.length / 2)
  return box(terminals.slice(0, half), terminals.slice(half))
}

/**
 * A connector's units as its record lists them, then `rest` for the cavities no
 * unit took. Without units it is one `device` box.
 */
function deviceUnits(conn: Connector, record: LibraryPart | undefined): ResolvedUnit[] {
  const circuit = record?.connector?.circuit
  const role = circuit?.role ?? 'other'
  const unit = (key: string, symbol: UnitSymbol, own: CircuitRole, index: number, shape: Box): ResolvedUnit => ({
    ownerId: conn.id,
    key,
    designator: conn.designator,
    symbol,
    role: own,
    index,
    ...shape
  })
  if (!circuit?.units.length) return [unit('device', 'box', role, 0, cavityBox(sortedCavities(conn)))]

  const byPosition = new Map<string, Cavity>()
  for (const c of conn.cavities) if (!byPosition.has(c.position)) byPosition.set(c.position, c)
  const claimed = new Set<Id>()
  const claim = (key: string, position: string): Terminal => {
    const cavity = byPosition.get(position)
    if (!cavity || claimed.has(cavity.id)) return { key, label: position, endpoint: null }
    claimed.add(cavity.id)
    return { ...cavityTerminal(cavity), key }
  }

  const shape = (u: LibraryCircuitUnit): Box => {
    if (u.symbol === 'box') {
      const side = (list: string[] = []): Terminal[] =>
        list.map((position) => claim(byPosition.get(position)?.id ?? position, position))
      return box(side(u.top), side(u.bottom), side(u.left), side(u.right))
    }
    const pins = Object.entries(SYMBOL_PINS[u.symbol]).map(([name, at]) => ({
      ...claim(name, u.pins[name] ?? ''),
      ...at
    }))
    return { cols: 1, rows: 1, pins }
  }
  const units = circuit.units.map((u, i) => unit(u.key, u.symbol, u.role ?? role, i, shape(u)))

  const rest = sortedCavities(conn).filter((c) => !claimed.has(c.id))
  if (rest.length) units.push(unit('rest', 'box', role, units.length, cavityBox(rest)))
  return units
}

/** A unit of one pin in the middle of its cell. */
function pointUnit(
  ownerId: Id,
  key: string,
  designator: string,
  symbol: 'junction' | 'endmark' | 'shield',
  index: number,
  label: string,
  endpoint: Endpoint
): ResolvedUnit {
  const pins: UnitPin[] = [{ key, label, endpoint, x: 20, y: 20, dir: 'any' }]
  return { ownerId, key, designator, symbol, role: 'other', index, cols: 1, rows: 1, pins }
}

export function resolveUnits(doc: HarnessDocument, catalog?: CircuitCatalog): CircuitUnits {
  const owners: { designator: string; units: ResolvedUnit[] }[] = []
  const missingRecords: CircuitUnits['missingRecords'] = []

  for (const conn of doc.connectors) {
    const partNumber = conn.housing?.partNumber
    const record = partNumber ? catalog?.part(partNumber) : undefined
    if (partNumber && !record) missingRecords.push({ ownerId: conn.id, designator: conn.designator, partNumber })
    owners.push({ designator: conn.designator, units: deviceUnits(conn, record) })
  }

  // A splice in a rail is not a unit: its place follows from the rail.
  const inRail = new Map<Id, Rail>()
  for (const rail of doc.circuit?.rails ?? []) for (const id of rail.spliceIds) inRail.set(id, rail)
  for (const { id, designator } of doc.splices) {
    if (inRail.has(id)) continue
    const unit = pointUnit(id, 'self', designator, 'junction', 0, designator, { type: 'splice', spliceId: id })
    owners.push({ designator, units: [unit] })
  }

  for (const { id, designator, landsOn } of doc.freeTerminals) {
    const label = landsOn ? `${designator} ${landsOn}` : designator
    const unit = pointUnit(id, 'self', designator, 'endmark', 0, label, { type: 'freeTerminal', terminalId: id })
    owners.push({ designator, units: [unit] })
  }

  const wired = new Set(doc.wires.flatMap((w) => w.ends.map(endpointHandleId)))
  for (const { id, name } of doc.cables) {
    const units = (['a', 'b'] as const)
      .map((end): Endpoint & { type: 'shield' } => ({ type: 'shield', cableId: id, end }))
      .filter((ep) => wired.has(endpointHandleId(ep)))
      .map((ep, i) => pointUnit(id, `shield:${ep.end}`, name, 'shield', i, name, ep))
    owners.push({ designator: name, units })
  }

  const unclear = new Set(bodiesWithOneId(doc).map(([{ id }]) => id))
  const list = owners
    .sort((a, b) => natCompare(a.designator, b.designator))
    .flatMap((o) => o.units.filter((u) => !unclear.has(u.ownerId)))

  const unitKey = (ownerId: Id, key: string): string => JSON.stringify([ownerId, key])
  const byKey = new Map(list.map((u) => [unitKey(u.ownerId, u.key), u]))
  const byEndpoint = new Map<string, { unit: ResolvedUnit; pin: UnitPin }>()
  for (const unit of list)
    for (const pin of unit.pins) if (pin.endpoint) byEndpoint.set(endpointHandleId(pin.endpoint), { unit, pin })

  return {
    list,
    get: (ownerId, key) => byKey.get(unitKey(ownerId, key)),
    at: (ep) => {
      if (ep.type === 'splice') {
        const rail = inRail.get(ep.spliceId)
        if (rail) return { rail, spliceId: ep.spliceId }
      }
      return byEndpoint.get(endpointHandleId(ep)) ?? null
    },
    unclear,
    missingRecords
  }
}
