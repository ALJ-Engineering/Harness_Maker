import type { Rect } from '../print/sheet'
import { estimateTextWidthMm, wrapAll } from '../print/text'

/** Text on a sheet: how wide it is, how it wraps, and where its lines go. */

export interface PlacedText {
  text: string
  x: number // the anchor, on the baseline
  y: number
  size: number
  anchor: 'start' | 'middle' | 'end'
  rotated: boolean // a quarter turn to the left about (x, y): reads upwards
  box: Rect // what it covers, turned or not
  of: string // `wire:<id>`, `unit:<ownerId>:<key>`, `rail:<id>`, `table:<ownerId>` or `link:<wireId>`
}

/** Names in a sentence: `a`, `a and b`, `a, b and c`. */
export const listed = (names: string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

export const WIRE_SIZE = 2.2
export const TAG_SIZES = [2.5, 2, 1.6]
export const SMALL = 2
/** Of the text size: above the baseline, below it, and from one line to the next. */
const ASCENT = 0.75
const DESCENT = 0.2
export const LEADING = 1.1

/** The estimate counts a capital as a digit, which leaves `RD 18 AWG` a tenth too short. */
export function widthMm(text: string, size: number): number {
  let em = 0
  for (const ch of text) {
    if (/[A-EGHKN-SU-Y]/.test(ch)) em += 0.1
    else if (/[─▸◂]/.test(ch)) em += 0.4
  }
  return estimateTextWidthMm(text, size) + em * size
}

/** Stands for the space between a value and its unit, which are one word. */
const TIED = '\ue000'

/** `wrapAll` to lines that are no wider than this by `widthMm`, unless `1.5 mm²` or `18 AWG` alone is. */
export function wrap(text: string, size: number, maxMm: number): string[] {
  if (widthMm(text, size) <= maxMm) return [text]
  const tied = text.replace(/(\d) (?=(mm²|AWG)(\s|$))/g, `$1${TIED}`)
  const sizes = tied.split(/\s+/).filter((word) => word.includes(TIED))
  const room = Math.max(maxMm * 0.88, ...sizes.map((word) => estimateTextWidthMm(word, size)))
  return wrapAll(tied, size, room).map((line) => line.replaceAll(TIED, ' '))
}

/** A wire's label. The number stands first. */
export interface Label {
  number: string | null
  text: string // may be empty if there is a number
}

export const oneLine = ({ number, text }: Label): string => [number, text].filter(Boolean).join(' ')
/** The label in lines no wider than this. The first break is after the number, which is always in one piece. */
export function wrapLabel(label: Label, size: number, maxMm: number): string[] {
  const { number, text } = label
  if (number === null) return wrap(text, size, maxMm)
  return !text || widthMm(oneLine(label), size) <= maxMm ? [oneLine(label)] : [number, ...wrap(text, size, maxMm)]
}

export const thickness = (lines: number, size: number): number => (ASCENT + DESCENT + (lines - 1) * LEADING) * size

/** Lines of text as one block: `rect` is what they cover, `anchor` how they line up in it. */
export interface Block {
  rect: Rect
  anchor: PlacedText['anchor']
  rotated: boolean
  /** More lines than planned go up (or left, when turned) instead of down (or right). */
  grows?: 'back'
}

export function textLine({ rect, anchor, rotated }: Block, line: number, text: string, size: number, of: string): PlacedText {
  const w = widthMm(text, size)
  const down = (ASCENT + line * LEADING) * size
  const share = anchor === 'start' ? 0 : anchor === 'middle' ? 0.5 : 1
  const x = rotated ? rect.x + down : rect.x + share * rect.w
  const y = rotated ? rect.y + (1 - share) * rect.h : rect.y + down
  const [ascent, tall] = [ASCENT * size, (ASCENT + DESCENT) * size]
  const box = rotated
    ? { x: x - ascent, y: y - (1 - share) * w, w: tall, h: w }
    : { x: x - share * w, y: y - ascent, w, h: tall }
  return { text, x, y, size, anchor, rotated, box, of }
}

export const textLines = (block: Block, lines: string[], size: number, of: string): PlacedText[] =>
  lines.map((text, i) => textLine(block, i, text, size, of))
export const flat = (rect: Rect, anchor: Block['anchor'] = 'start'): Block => ({ rect, anchor, rotated: false })
