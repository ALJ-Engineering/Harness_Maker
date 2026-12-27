import type { HarnessDocument } from '@shared/model/schema'
import { natCompare } from '@shared/model/anchors'
import { isCircuit } from '@shared/model/circuitLayout'
import { ownerName } from '@shared/circuit/edit'
import { resolveUnits, unitName, type CircuitCatalog } from '@shared/circuit/units'
import { unplacedUnits } from '@shared/circuit/wires'

/** The layout of a PLC schematic. Units have the names the `circuit-*` ops take; sheets count from 1, cells from 0. */
export interface ShowCircuit {
  rails: { name: string; side: 'top' | 'bottom'; splices: string[] }[]
  sheets: { number: number; title?: string; units: { unit: string; column: number; row: number }[] }[]
  /** Units with a wire and no cell: what `circuit-generate` would place. */
  unplaced: string[]
}

export interface ShowResult {
  bodies: { designator: string; kind: 'connector' | 'terminal' | 'splice'; partNumber: string }[]
  wireCount: number
  cables: { name: string; partNumber: string; cores: number }[]
  /** Only for the drawing type `circuit`. */
  circuit?: ShowCircuit
}

/** What a schematic is shown with when no library says which units its devices have. */
export const ONE_BOX = 'every device counts as one box'

/** `harness show`: bodies by designator (natural order) with part numbers, the wire count, cables. Fs-free. */
export function showDocument(doc: HarnessDocument, catalog?: CircuitCatalog): ShowResult {
  const bodies: ShowResult['bodies'] = [
    ...doc.connectors.map((c) => ({ designator: c.designator, kind: 'connector' as const, partNumber: c.housing?.partNumber ?? '' })),
    ...doc.freeTerminals.map((t) => ({ designator: t.designator, kind: 'terminal' as const, partNumber: t.part?.partNumber ?? '' })),
    ...doc.splices.map((s) => ({ designator: s.designator, kind: 'splice' as const, partNumber: s.part?.partNumber ?? '' }))
  ].sort((a, b) => natCompare(a.designator, b.designator))
  const cables = doc.cables.map((c) => ({ name: c.name, partNumber: c.part?.partNumber ?? '', cores: c.coreWireIds.length }))
  return {
    bodies,
    wireCount: doc.wires.length,
    cables,
    ...(isCircuit(doc) ? { circuit: showCircuit(doc, catalog) } : {})
  }
}

/**
 * The sheets list what the document STORES, not what is drawn: a unit whose
 * record is gone still keeps its cell and its sheet, and `circuit-unplace`
 * takes the name printed here.
 */
function showCircuit(doc: HarnessDocument, catalog?: CircuitCatalog): ShowCircuit {
  const { rails = [], sheets = [], placements = [] } = doc.circuit ?? {}
  const name = (id: string): string => ownerName(doc, id) ?? id
  return {
    rails: rails.map((r) => ({ name: r.name, side: r.side, splices: r.spliceIds.map(name) })),
    sheets: sheets.map((s, i) => ({
      number: i + 1,
      ...(s.title ? { title: s.title } : {}),
      units: placements
        .filter((p) => p.sheetId === s.id)
        .map((p) => ({ unit: unitName(name(p.ownerId), p.unit), column: p.column, row: p.row }))
        .sort((a, b) => a.column - b.column || a.row - b.row || natCompare(a.unit, b.unit))
    })),
    unplaced: unplacedUnits(doc, resolveUnits(doc, catalog)).map((u) => unitName(u.designator, u.key))
  }
}

/** The lines `harness show` prints for a PLC schematic. */
export function formatCircuit({ rails, sheets, unplaced }: ShowCircuit): string[] {
  const width = Math.max(0, ...rails.map((r) => r.name.length))
  return [
    'drawing type: PLC schematic',
    rails.length ? 'rails:' : 'rails: none',
    ...rails.map((r) => `  ${r.name.padEnd(width)}  ${r.side.padEnd(6)}  ${r.splices.join(', ')}`),
    ...(sheets.length ? [] : ['sheets: none']),
    ...sheets.flatMap((s) => [
      `sheet ${s.number}${s.title ? `, ${s.title}` : ''}:${s.units.length ? '' : ' empty'}`,
      ...s.units.map((u) => `  column ${u.column}  row ${u.row}  ${u.unit}`)
    ]),
    `wired but not placed: ${unplaced.join(', ') || 'none'}`
  ]
}
