import { fmt, svgText } from '../../print/text'
import { CELLS_X, CELLS_Y, unitRect } from '../grid'
import type { ResolvedUnit, UnitSymbol } from '../units'

/**
 * How each symbol looks: IEC 60617 as electricians know it, as shapes in mm from
 * the cell's top-left corner. A lead goes from every pin of `pins.ts` to the body.
 * The art keeps clear of the texts of `unitTexts`: the name at the top left (lower
 * down in a motor, after the first pole of three) and the labels beside the leads.
 */
type Shape =
  | { line: number[]; dashed?: true } // x, y of each point in turn
  | { rect: [x: number, y: number, w: number, h: number]; solid?: true }
  | { circle: [x: number, y: number, r: number]; fill?: '#000' | '#fff'; dashed?: true }
  | { text: string; at: [x: number, y: number]; size: number } // the middle, on the baseline

/** Width of the lines of a symbol. */
const LINE = 0.18
/** A dot where wires join, and a junction. A larger one would reach the label of a wire that starts at a rail. */
export const DOT_R = 0.5

const line = (...points: number[]): Shape => ({ line: points })
/** What links the moving parts of a device. */
const link = (...points: number[]): Shape => ({ line: points, dashed: true })

/** The leads of a two-pole symbol to its body, which is from `top` to `bottom`. */
const leads = (top: number, bottom: number): Shape[] => [line(20, 7.5, 20, top), line(20, 30, 20, bottom)]

/** A circle's arc as a line, from one angle to another in degrees, clockwise from the right. */
const arc = (x: number, y: number, r: number, start: number, end: number): number[] =>
  Array.from({ length: Math.round((end - start) / 5) + 1 }, (_, i) => ((start + i * 5) * Math.PI) / 180).flatMap((a) => [
    x + r * Math.cos(a),
    y + r * Math.sin(a)
  ])

/** The cross of a circuit breaker, on the fixed contact. */
const cross = (x: number, y: number, r: number): Shape[] => [
  line(x - r, y - r, x + r, y + r),
  line(x - r, y + r, x + r, y - r)
]

const makeContact: Shape[] = [line(20, 7.5, 20, 16), line(20, 30, 20, 22.5, 16.75, 16)]
/** The blade rests on the seat, which it leaves when it moves to the right. */
const breakContact: Shape[] = [line(20, 7.5, 20, 16, 23.25, 16), line(20, 30, 20, 22.5, 24, 14.5)]

/** The button of a push button, at the end of its rod. */
const button = line(10.5, 16.75, 9, 16.75, 9, 21.75, 10.5, 21.75)

/** Three make contacts that move together, a little lower to leave the name its room. */
const poles: Shape[] = [
  ...[7.5, 20, 32.5].flatMap((x) => [line(x, 7.5, x, 17), line(x, 30, x, 22.5, x - 2.5, 17)]),
  link(6.36, 20, 31.36, 20)
]

/** A circle with its letter. The three-phase pins and the earth reach it in square turns. */
const motor = (phases: string): Shape[] => [
  { circle: [20, 20.25, 6.25] },
  { text: 'M', at: [20, 20.4], size: 4.5 },
  { text: phases, at: [20, 24.1], size: 3 },
  line(35, 20, 26.25, 20)
]
const outerPhases: Shape[] = [line(7.5, 7.5, 7.5, 12.5, 16.5, 12.5, 16.5, 15.09), line(32.5, 7.5, 32.5, 12.5, 23.5, 12.5, 23.5, 15.09)]

const SYMBOL_ART: Record<Exclude<UnitSymbol, 'box'>, Shape[]> = {
  coil: [...leads(16, 21.5), { rect: [14, 16, 12, 5.5] }],
  no: makeContact,
  nc: breakContact,
  // The common contact is at the top: its blade rests on the seat of `nc` and moves over to `no`.
  changeover: [line(20, 7.5, 20, 15, 24, 23), line(20, 30, 20, 21.5), line(32.5, 30, 32.5, 21.5, 23.25, 21.5)],
  pushbutton: [...makeContact, link(9, 19.25, 18.38, 19.25), button],
  'pushbutton-nc': [...breakContact, link(9, 19.25, 21.63, 19.25), button],
  estop: [...breakContact, link(8.88, 19.25, 21.63, 19.25), line(...arc(10.25, 19.25, 3.25, 115, 245), 8.88, 22.2)],
  lamp: [...leads(15.75, 22.25), { circle: [20, 19, 3.25] }, ...cross(20, 19, 2.3)],
  fuse: [{ rect: [18.5, 15, 3, 7.5] }, line(20, 7.5, 20, 30)],
  resistor: [...leads(15, 22.5), { rect: [18.5, 15, 3, 7.5] }],
  diode: [line(20, 7.5, 20, 30), line(17.25, 16.5, 22.75, 16.5, 20, 21.25, 17.25, 16.5), line(17.25, 21.25, 22.75, 21.25)],
  // Two cells: the long thin plate is plus, the short thick one minus.
  battery: [
    ...leads(16.5, 21.9),
    line(15.5, 16.5, 24.5, 16.5),
    { rect: [17.75, 17.7, 4.5, 0.7], solid: true },
    line(15.5, 20, 24.5, 20),
    { rect: [17.75, 21.2, 4.5, 0.7], solid: true },
    line(26, 14.25, 28, 14.25),
    line(27, 13.25, 27, 15.25)
  ],
  'plc-input': [
    line(20, 7.5, 20, 16),
    { rect: [13, 16, 14, 7.5] },
    { text: 'PLC', at: [20, 19.4], size: 2.2 },
    { text: 'input', at: [20, 22.1], size: 2.2 }
  ],
  // The earth sign in a circle.
  pe: [
    { circle: [20, 20.25, 4.5] },
    line(20, 7.5, 20, 19.25),
    line(17, 19.25, 23, 19.25),
    line(18, 20.75, 22, 20.75),
    line(19, 22.25, 21, 22.25)
  ],
  // A box with the diamond of a proximity sensor.
  sensor3: [
    { rect: [14, 16, 12, 7.5] },
    line(20, 17.25, 22.5, 19.75, 20, 22.25, 17.5, 19.75, 20, 17.25),
    line(20, 7.5, 20, 16),
    line(20, 30, 20, 23.5),
    line(32.5, 30, 32.5, 19.75, 26, 19.75)
  ],
  breaker1: [...makeContact, ...cross(20, 16, 0.85)],
  contact3: poles,
  breaker3: [...poles, ...[7.5, 20, 32.5].flatMap((x) => cross(x, 17, 0.85))],
  motor1: [...motor('1~'), ...outerPhases],
  motor3: [...motor('3~'), ...outerPhases, line(20, 7.5, 20, 14)],
  junction: [{ circle: [20, 20, DOT_R], fill: '#000' }],
  // It covers the end of the wire.
  endmark: [{ circle: [20, 20, 1.2], fill: '#fff' }],
  // The dot is where the drain wire meets the shield round the cable.
  shield: [{ circle: [20, 20, 1.8], dashed: true }, { circle: [20, 20, DOT_R], fill: '#000' }]
}

function shapeSvg(s: Shape): string {
  if ('text' in s) return svgText(...s.at, s.text, { size: s.size, anchor: 'middle' })
  const dashes = 'dashed' in s ? ' stroke-dasharray="1.2 0.8"' : ''
  const pen = (fill: string): string => `fill="${fill}" stroke="#000" stroke-width="${LINE}"${dashes}`
  if ('rect' in s) {
    const [x, y, w, h] = s.rect.map(fmt)
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${s.solid ? 'fill="#000"' : pen('none')}/>`
  }
  if ('circle' in s) {
    const [x, y, r] = s.circle.map(fmt)
    return `<circle cx="${x}" cy="${y}" r="${r}" ${s.fill === '#000' ? 'fill="#000"' : pen(s.fill ?? 'none')}/>`
  }
  const points = s.line.map(fmt).join(' ').replace(/(\S+) (\S+)/g, '$1,$2')
  return `<polyline points="${points}" ${pen('none')}/>`
}

/** A unit's symbol as SVG, drawn from the top-left corner of its first cell. A box is as large as its unit. */
export function symbolSvg(unit: ResolvedUnit): string {
  if (unit.symbol !== 'box') return SYMBOL_ART[unit.symbol].map(shapeSvg).join('')
  const { x, y, w, h } = unitRect(unit, 0, 0)!
  return shapeSvg({ rect: [x - CELLS_X, y - CELLS_Y, w, h] })
}
