import type { HarnessDocument, Vec2 } from './schema'

/**
 * Dragged formboard texts (`drawing.blocks.textOffsets`, 0.6.5): helpers shared
 * by the store (drag time) and the loader (load time), so both accept exactly
 * the same keys (ARCHITECTURE pitfall #13).
 *
 * A key names the text's owner: `body:<bodyId>`, `len:<segmentId>`, `blen:<segmentId>`,
 * `sleeve:<sleevingId>:<piece>`, `twist:<twistId>`, `label:<labelId>` (see
 * `textKey` in `formboard.ts`).
 */

/** An offset closer than this (mm) to zero is "back at auto": the entry is dropped. */
export const TEXT_OFFSET_SNAP_MM = 0.5

/** The owner-id sets a key is checked against. Build once per document. */
export function textKeyOwners(doc: HarnessDocument): (key: string) => boolean {
  const bodies = new Set([...doc.connectors, ...doc.freeTerminals, ...doc.splices].map((b) => b.id))
  const segments = new Set(doc.segments.map((s) => s.id))
  const sleeves = new Set(doc.sleeving.map((s) => s.id))
  const twists = new Set(doc.twists.map((t) => t.id))
  const labels = new Set(doc.labels.map((l) => l.id))
  return (key: string): boolean => {
    const i = key.indexOf(':')
    if (i < 0) return false
    const kind = key.slice(0, i)
    const rest = key.slice(i + 1)
    switch (kind) {
      case 'body':
        return bodies.has(rest)
      case 'len':
      case 'blen':
        return segments.has(rest)
      case 'twist':
        return twists.has(rest)
      case 'label':
        return labels.has(rest)
      case 'sleeve': {
        const m = /^(.+):(\d+)$/.exec(rest)
        return !!m && sleeves.has(m[1])
      }
      default:
        return false
    }
  }
}

const finiteVec = (v: unknown): v is Vec2 =>
  typeof v === 'object' &&
  v !== null &&
  Number.isFinite((v as Vec2).x) &&
  Number.isFinite((v as Vec2).y)

/**
 * The entries of `raw` that are a finite offset on a key whose owner exists and
 * that are not (within `TEXT_OFFSET_SNAP_MM`) zero, plus how many were dropped.
 */
export function cleanTextOffsets(
  doc: HarnessDocument,
  raw: unknown
): { offsets: Record<string, Vec2>; dropped: number } {
  const offsets: Record<string, Vec2> = {}
  let dropped = 0
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { offsets, dropped: raw === undefined ? 0 : 1 }
  const owns = textKeyOwners(doc)
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!owns(key) || !finiteVec(v)) {
      dropped++
      continue
    }
    if (Math.hypot(v.x, v.y) < TEXT_OFFSET_SNAP_MM) continue
    offsets[key] = { x: v.x, y: v.y }
  }
  return { offsets, dropped }
}
