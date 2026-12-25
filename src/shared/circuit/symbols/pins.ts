/**
 * The pin table of every PLC-schematic symbol: where each pin sits in the symbol's
 * cell, in mm from the cell's top-left corner, and which way a wire leaves it.
 * Imports nothing from `parts/` — `librarySchema.ts` imports this file.
 */
export type PinDir = 'up' | 'down' | 'left' | 'right' | 'any'

export interface SymbolPin {
  x: number
  y: number
  dir: PinDir
}

/** `box` has no fixed pins: its record lists cavities by side. */
export type SymbolName =
  | 'box' | 'plc-input' | 'sensor3' | 'coil' | 'no' | 'nc' | 'changeover' | 'pushbutton' | 'pushbutton-nc'
  | 'estop' | 'lamp' | 'fuse' | 'resistor' | 'diode' | 'battery' | 'motor1' | 'motor3' | 'contact3'
  | 'breaker1' | 'breaker3' | 'pe'

// Columns, and the top and bottom pin rows.
const L = 7.5
const C = 20
const R = 32.5
const up = (x: number): SymbolPin => ({ x, y: 7.5, dir: 'up' })
const down = (x: number): SymbolPin => ({ x, y: 30, dir: 'down' })

const twoPole = { '1': up(C), '2': down(C) }
const threePole = { in1: up(L), in2: up(C), in3: up(R), out1: down(L), out2: down(C), out3: down(R) }
/** The protective earth of a motor, on its right side. */
const sidePe: SymbolPin = { x: 35, y: 20, dir: 'right' }

export const SYMBOL_PINS: Record<Exclude<SymbolName, 'box'>, Record<string, SymbolPin>> = {
  coil: twoPole,
  no: twoPole,
  nc: twoPole,
  pushbutton: twoPole,
  'pushbutton-nc': twoPole,
  estop: twoPole,
  lamp: twoPole,
  fuse: twoPole,
  resistor: twoPole,
  breaker1: twoPole,
  diode: { a: up(C), k: down(C) },
  battery: { plus: up(C), minus: down(C) },
  'plc-input': { in: up(C) },
  pe: { '1': up(C) },
  sensor3: { plus: up(C), out: down(C), minus: down(R) },
  changeover: { com: up(C), no: down(C), nc: down(R) },
  contact3: threePole,
  breaker3: threePole,
  motor1: { l: up(L), n: up(R), pe: sidePe },
  motor3: { u: up(L), v: up(C), w: up(R), pe: sidePe }
}

/** The symbols a coil switches. */
export const CONTACT_SYMBOLS: readonly SymbolName[] = ['no', 'nc', 'changeover', 'contact3']
/** These switch the contacts of their own part: they are operated by hand, or trip by themselves. */
export const OPERATED_SYMBOLS: readonly SymbolName[] = ['breaker1', 'breaker3', 'estop', 'pushbutton', 'pushbutton-nc']
