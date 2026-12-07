import type { HarnessDocument, SheetConfig } from '@shared/model/schema'
import { PLOTTER_DEFAULT_LENGTH_MM, PLOTTER_ROLL_WIDTH_MM, isRollPaper } from '@shared/model/schema'
import { computeCutList } from '@shared/export/bom'

/**
 * The numbers the bottom bar's stats chip shows. Pure; derived on demand.
 *
 * A cut row with no known length (`lengthMm: null` — an 'ea' part, or a run
 * whose contributors are all unknown) contributes 0, never `NaN`: the chip is a
 * running total, not a claim that every length is known.
 *
 * Callers memoise this on `doc` — the cut list walks every wire.
 */
export function docStats(doc: HarnessDocument): {
  wires: number
  totalLengthMm: number
  sheetLabel: string
} {
  const rows = computeCutList(doc)
  const totalLengthMm = rows.reduce((sum, r) => sum + (r.lengthMm ?? 0), 0)
  return { wires: doc.wires.length, totalLengthMm, sheetLabel: sheetLabel(doc.drawing.sheet) }
}

/**
 * Short sheet name for the stats chip: `A3 L`, or for a plotter roll its
 * size as width × length (`Plotter 914×2600 L`, `Plotter 297×1200 L`) — the
 * roll's width and length are what tell two plotter sheets apart.
 */
export function sheetLabel(sheet: SheetConfig): string {
  const o = sheet.orientation === 'portrait' ? 'P' : 'L'
  if (!isRollPaper(sheet.paper)) return `${sheet.paper} ${o}`
  return `Plotter ${PLOTTER_ROLL_WIDTH_MM[sheet.paper]}×${sheet.lengthMm ?? PLOTTER_DEFAULT_LENGTH_MM} ${o}`
}
