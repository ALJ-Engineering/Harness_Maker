import type { DrawingType, Endpoint, HarnessDocument, Id, Sleeving, SleevingType } from './schema'
import { endpointBodyId } from './endpoints'
import { allOf, cavitiesOf, either } from './sameIds'

/**
 * Human-readable label for an endpoint, e.g. "X1.3" or "T1 ring → B+ stud". In a
 * PLC schematic an id that two things have gives both: "K1.A1 or K2.A1".
 */
export function describeEndpoint(doc: HarnessDocument, ep: Endpoint): string {
  switch (ep.type) {
    case 'cavity':
      return either(cavitiesOf(doc, ep.cavityId).map((x) => `${x.connector.designator}.${x.cavity.position}`)) ?? 'cavity ?'
    case 'freeTerminal': {
      const terminals = allOf(doc, doc.freeTerminals, (f) => f.id === ep.terminalId)
      return (
        either(terminals.map((ft) => `${ft.designator} ${ft.kind}${ft.landsOn ? ` → ${ft.landsOn}` : ''}`)) ?? 'terminal ?'
      )
    }
    case 'splice': {
      const splices = allOf(doc, doc.splices, (s) => s.id === ep.spliceId)
      return either(splices.map((sp) => `${sp.designator} (${sp.kind})`)) ?? 'splice ?'
    }
    case 'shield': {
      const cables = allOf(doc, doc.cables, (c) => c.id === ep.cableId)
      return `${either(cables.map((c) => c.name ?? 'cable')) ?? 'cable'} shield ${ep.end}`
    }
  }
}

/** @see endpointBodyId — kept under its old name for existing callers. */
export function endpointNodeId(doc: HarnessDocument, ep: Endpoint): string | null {
  return endpointBodyId(doc, ep)
}

/** What each drawing type is called where the user chooses it. */
export const DRAWING_TYPE_LABEL: Record<DrawingType, string> = {
  formboard: 'Formboard harness',
  circuit: 'PLC schematic'
}

/** What each sleeving type is called on the drawing, in the BOM and in the panel. */
export const SLEEVING_TYPE_LABEL: Record<SleevingType, string> = {
  braided: 'Braided sleeve',
  convoluted: 'Convoluted tube',
  heatshrink: 'Heat shrink',
  pvc: 'PVC tube',
  tape: 'Tape'
}

/**
 * A sleeve as the BOM and the drawing name it when it has no part number:
 * type, size and colour, e.g. "PVC tube 5mm BK". Blank fields are left out.
 */
export function describeSleeving(sl: Pick<Sleeving, 'sleevingType' | 'size' | 'color'>): string {
  return [SLEEVING_TYPE_LABEL[sl.sleevingType] ?? sl.sleevingType, sl.size?.trim(), sl.color?.trim()]
    .filter(Boolean)
    .join(' ')
}

/** A sleeve's reference, `SL<n>` by its order in `doc.sleeving`: the cut list, BOM and drawing all use it. */
export function sleevingRef(doc: HarnessDocument, id: Id): string {
  const i = doc.sleeving.findIndex((s) => s.id === id)
  return i < 0 ? 'SL?' : `SL${i + 1}`
}
