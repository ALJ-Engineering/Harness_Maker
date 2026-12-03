import { describe, it, expect } from 'vitest'
import { A4_TILE_MARGIN_MM, A4_TILE_STRIP_MM, a4Tiles } from './a4Tiles'
import { sheetMm } from './sheet'

describe('a4Tiles', () => {
  it('cuts a landscape 297 mm roll into contiguous 190 mm columns on A4 portrait', () => {
    const tiles = a4Tiles(sheetMm({ paper: 'Plotter297', orientation: 'landscape', lengthMm: 1500 }))!
    expect(A4_TILE_STRIP_MM).toBe(190)
    expect(tiles.length).toBe(8)
    expect(tiles.map((t) => [t.src.x, t.src.w])).toEqual([
      [0, 190], [190, 190], [380, 190], [570, 190], [760, 190], [950, 190], [1140, 190], [1330, 170]
    ])
    for (const t of tiles) {
      expect(t.sheet).toEqual({ wMm: 210, hMm: 297 })
      // The whole width of the roll, 1:1, between the blank side margins.
      expect(t.src).toMatchObject({ y: 0, h: 297 })
      expect(t.at).toEqual({ x: A4_TILE_MARGIN_MM, y: 0 })
      expect(t.at.x + t.src.w).toBeLessThanOrEqual(t.sheet.wMm - A4_TILE_MARGIN_MM)
    }
  })

  it('cuts a portrait 297 mm roll into rows on A4 landscape', () => {
    const tiles = a4Tiles(sheetMm({ paper: 'Plotter297', orientation: 'portrait', lengthMm: 500 }))!
    expect(tiles.map((t) => [t.src.y, t.src.h])).toEqual([[0, 190], [190, 190], [380, 120]])
    for (const t of tiles) {
      expect(t.sheet).toEqual({ wMm: 297, hMm: 210 })
      expect(t.src).toMatchObject({ x: 0, w: 297 })
      expect(t.at).toEqual({ x: 0, y: A4_TILE_MARGIN_MM })
    }
  })

  it('a length that is an exact multiple grows no empty last sheet; Chromium’s 297.01 mm still counts', () => {
    expect(a4Tiles({ wMm: 380, hMm: 297.01 })!.map((t) => t.src.w)).toEqual([190, 190])
    expect(a4Tiles({ wMm: 297.01, hMm: 297 })!.length).toBe(2)
  })

  it('is null for a sheet that is not the 297 mm roll', () => {
    expect(a4Tiles(sheetMm({ paper: 'Plotter', orientation: 'landscape', lengthMm: 2000 }))).toBeNull()
    expect(a4Tiles(sheetMm({ paper: 'A2', orientation: 'landscape' }))).toBeNull()
  })

  it('marks both cut edges of the strip outside the drawing, and labels the sheets in assembly order', () => {
    const tiles = a4Tiles({ wMm: 400, hMm: 297 }, 'X1 rev A')!
    const [first, , last] = tiles
    // Cut marks: at x = 10 and x = 10 + 190, in the top and bottom bands only.
    expect([...new Set(first.cutMarks.map((m) => m.x1))]).toEqual([10, 200])
    for (const m of first.cutMarks) {
      expect(m.x1).toBe(m.x2)
      expect(Math.min(m.y1, m.y2) >= 288 || Math.max(m.y1, m.y2) <= 9).toBe(true)
    }
    expect(first.labels.map((l) => l.text)).toEqual(['X1 rev A  ·  sheet 1 of 3', 'sheet 2 overlaps here'])
    expect(last.labels.map((l) => l.text)).toEqual([
      'X1 rev A  ·  sheet 3 of 3  ·  trim this edge on the marks, lay it over sheet 2'
    ])
    // Labels sit in the side margins, clear of the strip.
    for (const l of first.labels) expect(l.vertical && (l.x < 10 || l.x > 200)).toBe(true)
    expect(a4Tiles({ wMm: 400, hMm: 297 })![0].labels[0].text).toBe('sheet 1 of 3')
  })
})
