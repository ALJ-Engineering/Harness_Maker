import type { Rect } from '../print/sheet'
import { CELL_COLUMNS, CELL_ROWS } from '../model/circuitLayout'
import type { ResolvedUnit } from './units'

/** The measurements of a PLC-schematic sheet, in mm from the paper's top-left corner. */

export const SHEET = { wMm: 420, hMm: 297 }
export const FRAME = 10
export const COLS = CELL_COLUMNS
export const ROWS = CELL_ROWS
export const COL_W = 40
export const ROW_H = 37.5
/** The top-left corner of cell 0, 0. Rails run the full width of the cells. */
export const CELLS_X = 10
export const CELLS_Y = 40
export const TOP_RAIL_Y = [20, 25, 30, 35]
export const BOTTOM_RAIL_Y = [232.5, 237.5]
/** Where the contact tables and the rail links go. */
export const TABLE_BAND = { y: 240, h: 30 }
/** The title strip. */
export const STRIP = { y: 271, h: 16 }
export const GRID = 2.5

/**
 * What a placed unit covers: its pins are on the border, no wire goes inside.
 * Null for a junction, end mark or shield, which is a point.
 */
export function unitRect(u: ResolvedUnit, column: number, row: number): Rect | null {
  if (u.symbol === 'junction' || u.symbol === 'endmark' || u.symbol === 'shield') return null
  return {
    x: CELLS_X + column * COL_W + 5,
    y: CELLS_Y + row * ROW_H + 7.5,
    w: u.cols * COL_W - 10,
    h: u.rows * ROW_H - 15
  }
}
