import type { CircuitLayout, CircuitSheet, HarnessDocument, Id, Rail, UnitPlacement } from './schema'

/**
 * The stored PLC-schematic layout (`HarnessDocument.circuit`, 0.7.0): one
 * definition of a valid section, shared by the loader and the store. Imports
 * `schema` only — `geometry.ts` reads `isCircuit`.
 */

/** Cell grid of a sheet: columns 0..CELL_COLUMNS-1, rows 0..CELL_ROWS-1. */
export const CELL_COLUMNS = 10
export const CELL_ROWS = 5

/** True if the document is drawn as a PLC schematic instead of a formboard. */
export function isCircuit(doc: HarnessDocument): boolean {
  return doc.drawing.type === 'circuit'
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

const isCell = (v: unknown, count: number): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < count

/**
 * The valid part of `raw` as a circuit section of `doc`, plus how many entries
 * were dropped. No section when nothing is left. A unit key is not checked:
 * the library that defines it may be missing on this machine.
 */
export function cleanCircuitLayout(
  doc: HarnessDocument,
  raw: unknown
): { circuit: CircuitLayout | undefined; dropped: number } {
  if (!isObject(raw)) return { circuit: undefined, dropped: raw === undefined ? 0 : 1 }
  let dropped = 0
  const list = (v: unknown): unknown[] => {
    if (Array.isArray(v)) return v
    if (v !== undefined) dropped++
    return []
  }

  const splices = new Set(doc.splices.map((s) => s.id))
  const inRail = new Set<Id>()
  const rails: Rail[] = []
  const railIds = new Set<Id>()
  for (const r of list(raw.rails)) {
    if (
      !isObject(r) ||
      !isText(r.id) ||
      railIds.has(r.id) ||
      typeof r.name !== 'string' ||
      (r.side !== 'top' && r.side !== 'bottom') ||
      !Array.isArray(r.spliceIds)
    ) {
      dropped++
      continue
    }
    const spliceIds: Id[] = []
    for (const id of r.spliceIds as unknown[]) {
      if (typeof id !== 'string' || !splices.has(id) || inRail.has(id)) {
        dropped++
        continue
      }
      inRail.add(id)
      spliceIds.push(id)
    }
    if (!spliceIds.length) {
      // Already counted if it lost its splices just now.
      if (!r.spliceIds.length) dropped++
      continue
    }
    railIds.add(r.id)
    rails.push({ id: r.id, name: r.name, side: r.side, spliceIds })
  }

  const sheets: CircuitSheet[] = []
  const sheetIds = new Set<Id>()
  for (const s of list(raw.sheets)) {
    if (!isObject(s) || !isText(s.id) || sheetIds.has(s.id)) {
      dropped++
      continue
    }
    sheetIds.add(s.id)
    const sheet: CircuitSheet = { id: s.id }
    if (typeof s.title === 'string') sheet.title = s.title
    else if (s.title !== undefined) dropped++
    sheets.push(sheet)
  }

  const owners = new Set(
    [...doc.connectors, ...doc.splices, ...doc.freeTerminals, ...doc.cables].map((e) => e.id)
  )
  const placed = new Set<string>()
  const placements: UnitPlacement[] = []
  for (const p of list(raw.placements)) {
    if (
      !isObject(p) ||
      !isText(p.ownerId) ||
      !owners.has(p.ownerId) ||
      inRail.has(p.ownerId) ||
      !isText(p.unit) ||
      !isText(p.sheetId) ||
      !sheetIds.has(p.sheetId) ||
      !isCell(p.column, CELL_COLUMNS) ||
      !isCell(p.row, CELL_ROWS)
    ) {
      dropped++
      continue
    }
    const key = JSON.stringify([p.ownerId, p.unit])
    if (placed.has(key)) {
      dropped++
      continue
    }
    placed.add(key)
    placements.push({ ownerId: p.ownerId, unit: p.unit, sheetId: p.sheetId, column: p.column, row: p.row })
  }

  const empty = !rails.length && !sheets.length && !placements.length
  return { circuit: empty ? undefined : { rails, sheets, placements }, dropped }
}

/**
 * Drop what no longer holds from `doc.circuit`, in place (safe on an Immer
 * draft). A section with nothing to drop is left as the same object.
 */
export function pruneCircuitLayout(doc: HarnessDocument): void {
  if (doc.circuit === undefined) return
  const { circuit, dropped } = cleanCircuitLayout(doc, doc.circuit)
  if (!circuit) delete doc.circuit
  else if (dropped) doc.circuit = circuit
}
