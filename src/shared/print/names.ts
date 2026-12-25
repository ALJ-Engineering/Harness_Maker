import type { EntityRef } from '../drc/types'
import type { HarnessDocument, Id, RouteNode, Segment } from '../model/schema'

/**
 * How the board findings (`sheetFindings.ts`, `overlaps.ts`) name what is on the
 * drawing. An id that no longer resolves is named by the id itself, so a finding
 * never silently disappears.
 */

/** A placed body's display name and DRC ref, or null when no body has that id. */
export function bodyOf(doc: HarnessDocument, id: Id): { name: string; ref: EntityRef } | null {
  const c = doc.connectors.find((x) => x.id === id)
  if (c) return { name: c.designator, ref: { kind: 'connector', id } }
  const t = doc.freeTerminals.find((x) => x.id === id)
  if (t) return { name: t.designator, ref: { kind: 'freeTerminal', id } }
  const s = doc.splices.find((x) => x.id === id)
  if (s) return { name: s.designator, ref: { kind: 'splice', id } }
  const cab = doc.cables.find((x) => x.id === id)
  if (cab) return { name: cab.name, ref: { kind: 'cable', id } }
  return null
}

export const nameOf = (doc: HarnessDocument, id: Id): string => bodyOf(doc, id)?.name ?? id

const nodeName = (doc: HarnessDocument, n: RouteNode): string =>
  n.type === 'body' ? nameOf(doc, n.refId) : 'branch point'

/** `X1–X2`: a segment by the two things it joins. */
export const segmentEnds = (doc: HarnessDocument, seg: Segment): string =>
  `${nodeName(doc, seg.from)}–${nodeName(doc, seg.to)}`
