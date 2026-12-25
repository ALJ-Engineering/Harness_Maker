import type { Vec2 } from '../model/schema'
import type { Rect } from '../print/sheet'
import { near, unitOf, within } from './scene'
import {
  flat,
  SMALL,
  TAG_SIZES,
  textLine,
  textLines,
  thickness,
  widthMm,
  wrap,
  type Block,
  type PlacedText
} from './texts'
import type { ResolvedUnit, UnitPin } from './units'

/** The top-left corner of the room for a device's name and reference beside its symbol, and the width of it. */
function tagRoom(u: ResolvedUnit): { x: number; y: number; w: number } {
  // A motor's circle leaves the lower corner free; three poles leave the space after the first.
  if (u.symbol === 'motor1' || u.symbol === 'motor3') return { x: 5.4, y: 23.4, w: 8 }
  if (u.symbol === 'contact3' || u.symbol === 'breaker3') return { x: 8.6, y: 11.2, w: 7.2 }
  return { x: 5.4, y: 8.1, w: 13 }
}

/**
 * The texts in and beside a symbol: `-K1`, a reference, and each pin's label.
 * The symbol art has to keep clear of them. `fits` is false if two overlap.
 */
export function unitTexts(u: ResolvedUnit, corner: Vec2, rect: Rect, ref: string | null): { texts: PlacedText[]; fits: boolean } {
  const of = unitOf(u)
  const texts: PlacedText[] = []
  let fits = true
  const clear = (list: PlacedText[], area: Rect): boolean =>
    list.every((t) => within(t.box, area) && !texts.some((o) => near(t.box, o.box, 0.1)))
  /** The first variant with room, else the first of all. */
  const put = (variants: PlacedText[][], area: Rect): void => {
    const found = variants.find((v) => clear(v, area))
    if (!found) fits = false
    texts.push(...(found ?? variants[0] ?? []))
  }

  const tall = thickness(1, SMALL)
  /** A label's lines, going into the symbol from its top or bottom pin. */
  const label = (p: UnitPin, x: number, w: number, anchor: Block['anchor']): PlacedText[] => {
    const lines = wrap(p.label, SMALL, w)
    const h = thickness(lines.length, SMALL)
    const y = p.dir === 'up' ? rect.y + 0.4 : rect.y + rect.h - 0.4 - h
    return textLines(flat({ x, y, w, h }, anchor), lines, SMALL, of)
  }

  // Beside a lead there is room to 2.3 mm outside the symbol; the wires start at 2.5.
  const beside: Rect = { x: rect.x, y: rect.y, w: rect.w + 2.3, h: rect.h }
  for (const dir of ['up', 'down', 'left', 'right'] as const) {
    const row = u.pins.filter((p) => p.dir === dir && p.label !== '')
    row.forEach((p, i) => {
      const x = corner.x + p.x
      const y = corner.y + p.y
      if (dir === 'left' || dir === 'right') {
        // Under the pin's level, so that it stays clear of a top pin's label. A motor has its circle there.
        const w = u.symbol === 'box' ? 12 : 6
        const lines = wrap(p.label, SMALL, w)
        const h = thickness(lines.length, SMALL)
        const top = u.symbol === 'box' ? y - 0.1 : y - 0.4 - h
        const at = { x: dir === 'left' ? x + 0.7 : x - 0.7 - w, y: top, w, h }
        put([textLines(flat(at, dir === 'left' ? 'start' : 'end'), lines, SMALL, of)], rect)
        return
      }
      const before = i > 0 ? corner.x + row[i - 1].x : null
      const after = i + 1 < row.length ? corner.x + row[i + 1].x : null
      if (u.symbol === 'box') {
        // Under the pin, halfway to the next one at most.
        const left = before === null ? rect.x + 0.5 : (before + x) / 2 + 0.2
        const right = after === null ? rect.x + rect.w - 0.5 : (after + x) / 2 - 0.2
        const w = Math.min(right - left, Math.max(...wrap(p.label, SMALL, right - left).map((l) => widthMm(l, SMALL))))
        const start = Math.min(Math.max(x - w / 2, left), right - w)
        put([label(p, start, w + 1e-6, 'middle')], rect)
        return
      }
      const right = (after ?? beside.x + beside.w) - 0.9 - (x + 0.9) + (after === null ? 0.9 : 0)
      const left = x - 0.9 - ((before ?? rect.x) + (before === null ? 0 : 0.9))
      const full = widthMm(p.label, SMALL)
      const variants: PlacedText[][] = []
      if (full <= right) variants.push(label(p, x + 0.9, full, 'start'))
      if (full <= left) variants.push(label(p, x - 0.9 - full, full, 'end'))
      variants.push(label(p, x + 0.9, right, 'start'), label(p, x - 0.9 - left, left, 'end'))
      put(variants, beside)
    })
  }

  // The name, smaller when it is long, with the reference under it.
  const tag = `-${u.designator}`
  const room = u.symbol === 'box' ? { x: 0, y: 0, w: rect.w - 2 } : tagRoom(u)
  const size = TAG_SIZES.find((s) => wrap(tag, s, room.w).length <= 2) ?? TAG_SIZES.at(-1)!
  const lines = wrap(tag, size, room.w)
  const h = thickness(lines.length, size)
  const both = (x: number, y: number, w: number, anchor: Block['anchor']): PlacedText[] => [
    ...textLines(flat({ x, y, w, h }, anchor), lines, size, of),
    ...(ref === null ? [] : [textLine(flat({ x, y: y + h + 0.3, w, h: tall }, anchor), 0, ref, SMALL, of)])
  ]
  if (u.symbol !== 'box') {
    put([both(corner.x + room.x, corner.y + room.y, room.w, 'start')], rect)
    return { texts, fits }
  }
  const total = h + (ref === null ? 0 : 0.3 + tall)
  const middle = rect.y + (rect.h - total) / 2
  const w = Math.max(...lines.map((l) => widthMm(l, size)), ref === null ? 0 : widthMm(ref, SMALL))
  const variants: PlacedText[][] = []
  // From the middle outwards, the centre first at each height.
  for (let dy = 0; dy < rect.h / 2; dy += 0.5)
    for (const y of dy ? [middle - dy, middle + dy] : [middle])
      for (let dx = 0; dx < (rect.w - w) / 2; dx += 2.5)
        for (const x of dx ? [-dx, dx] : [0]) variants.push(both(rect.x + (rect.w - w) / 2 + x, y, w, 'middle'))
  put(variants.length ? variants : [both(rect.x + 1, middle, rect.w - 2, 'middle')], rect)
  return { texts, fits }
}

/** Places for the name of a junction, end mark or shield: around the point. Their art stays within 2 mm of it. */
export function pointTexts(u: ResolvedUnit, p: Vec2): PlacedText[][] {
  const size = TAG_SIZES[0]
  const off = u.symbol === 'junction' ? 0.9 : 2.2
  return [16, 34].flatMap((max) => {
    const lines = wrap(`-${u.pins[0].label}`, size, max)
    const w = Math.max(...lines.map((l) => widthMm(l, size)))
    const h = thickness(lines.length, size)
    const places: [number, number, Block['anchor']][] = [
      [0.8, -off - h, 'start'],
      [0.8, off, 'start'],
      [-0.8 - w, -off - h, 'end'],
      [-0.8 - w, off, 'end'],
      [2.4, -h / 2, 'start'],
      [-2.4 - w, -h / 2, 'end'],
      [-w / 2, -2.4 - h, 'middle'],
      [-w / 2, 2.4, 'middle']
    ]
    return places.map(([dx, dy, anchor]) =>
      textLines(flat({ x: p.x + dx, y: p.y + dy, w, h }, anchor), lines, size, unitOf(u))
    )
  })
}
