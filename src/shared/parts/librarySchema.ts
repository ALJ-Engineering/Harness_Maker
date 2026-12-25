import type { FreeTerminalKind, Gauge, PartRef, SpliceKind } from '../model/schema'
import { SYMBOL_PINS, type SymbolName } from '../circuit/symbols/pins'
import { sanitisePartNumber } from './images'

/**
 * The parts library's own record format — one JSON file per part under
 * `<lib>/parts/<stem>.json`. Deliberately separate from the harness schema: a
 * document references parts by `PartRef` only and must open without any
 * library present. Versioned independently.
 */
export const LIBRARY_VERSION = '1.4.0'

export const PART_KINDS = [
  'connector', 'pin', 'seal', 'plug', 'accessory',
  'terminal', 'splice',
  'wire', 'cable', 'sleeving', 'tape', 'tie'
] as const
export type PartKind = (typeof PART_KINDS)[number]

export interface LibraryCavity {
  position: string
  defaultPin?: string
  defaultSeal?: string
}

/** One core of a multi-core cable, as the datasheet describes it. */
export interface LibraryCableCore {
  /** As the datasheet labels it: "1", "CAN_H", "BK". */
  name: string
  /** Base colour code, as `WireColor.base` ("WH", "GN"). */
  color: string
  /** As `WireColor.stripes`. */
  stripes?: string[]
  gauge: Gauge
  /** Cores sharing a pair label are twisted together. */
  pair?: string
}

export type GaugeRange = [min: number, max: number]

/**
 * A connector housing's face view (1.2.0): which side the picture
 * `images/<stem>.face.<ext>` shows, and how wide it prints. Without `side` the
 * picture is not drawn — the two sides are mirror images, so an unlabelled view
 * is a wiring error waiting to happen.
 */
export interface LibraryFaceView {
  side: 'wire' | 'mating'
  /** Printed width on the formboard, mm. Absent = the app default. */
  widthMm?: number
}

/**
 * The part photo's real size (1.3.0): `widthMm` is how wide the WHOLE picture
 * `images/<stem>.<ext>` is at 1:1, so the formboard prints it to scale instead
 * of at the fixed block width. Absent = the old fixed-width block.
 */
export interface LibraryPicture {
  widthMm?: number
}

export const CIRCUIT_ROLES = ['supply', 'safety', 'input', 'output', 'other'] as const
/** Which sheet of a PLC schematic a device or unit is proposed for. Nothing else. */
export type CircuitRole = (typeof CIRCUIT_ROLES)[number]

/** One drawn unit of a device: a symbol, and which cavity each of its pins is. */
export type LibraryCircuitUnit =
  | { key: string; role?: CircuitRole; symbol: 'box'; top?: string[]; bottom?: string[]; left?: string[]; right?: string[] }
  | { key: string; role?: CircuitRole; symbol: Exclude<SymbolName, 'box'>; pins: Record<string, string> }

/**
 * How a PLC schematic draws a device (1.4.0). It names cavities and symbols only:
 * no wire, colour, terminal or net — the drawing reads those from the harness.
 */
export interface LibraryCircuit {
  role?: CircuitRole
  units: LibraryCircuitUnit[]
}

export interface LibraryPart {
  libraryVersion: string
  partNumber: string
  kind: PartKind
  description: string
  manufacturer?: string
  datasheetUrl?: string
  notes?: string
  picture?: LibraryPicture
  connector?: {
    gender?: 'male' | 'female' | 'hybrid'
    matesWith?: string
    cavities: LibraryCavity[]
    faceView?: LibraryFaceView
    circuit?: LibraryCircuit
  }
  terminal?: { kind: FreeTerminalKind; studMm?: number; gaugeMm2?: GaugeRange }
  splice?: { kind: SpliceKind; gaugeMm2?: GaugeRange }
  pin?: { gaugeMm2?: GaugeRange }
  wire?: { gauge: Gauge; color?: string }
  cable?: { cores: LibraryCableCore[]; shield?: { drain: boolean }; jacketColor?: string }
}

const TERMINAL_KINDS: readonly string[] = ['ring', 'ferrule', 'eyelet', 'blade', 'fork', 'bare', 'tinned']
const SPLICE_KINDS: readonly string[] = ['butt', 'solder_sleeve', 'clip', 'weld', 'ultrasonic']
const GENDERS: readonly string[] = ['male', 'female', 'hybrid']

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const optNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
function optRange(v: unknown): GaugeRange | undefined {
  if (!Array.isArray(v) || v.length !== 2) return undefined
  const [a, b] = v
  return typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) ? [a, b] : undefined
}

/** The only shape the document ever receives from the library. */
export function refOf(p: LibraryPart): PartRef {
  const ref: PartRef = { partNumber: p.partNumber, description: p.description }
  if (p.manufacturer) ref.manufacturer = p.manufacturer
  return ref
}

/** An empty record of `kind`, with the kind detail a form needs to start from. */
export function newLibraryPart(kind: PartKind, partNumber: string): LibraryPart {
  const p: LibraryPart = { libraryVersion: LIBRARY_VERSION, partNumber, kind, description: '' }
  if (kind === 'connector') p.connector = { cavities: [] }
  if (kind === 'terminal') p.terminal = { kind: 'ring' }
  if (kind === 'splice') p.splice = { kind: 'butt' }
  if (kind === 'cable') p.cable = { cores: [] }
  return p
}

export function serializeLibraryPart(p: LibraryPart): string {
  return JSON.stringify(p, null, 2) + '\n'
}

function parseCavities(v: unknown): LibraryCavity[] | string {
  if (!Array.isArray(v)) return 'connector.cavities must be an array'
  const out: LibraryCavity[] = []
  const seen = new Set<string>()
  for (const c of v) {
    if (!isRec(c) || typeof c.position !== 'string' || c.position === '')
      return 'each cavity needs a string position'
    if (seen.has(c.position)) return `duplicate cavity position "${c.position}"`
    seen.add(c.position)
    const cav: LibraryCavity = { position: c.position }
    const pin = optStr(c.defaultPin)
    const seal = optStr(c.defaultSeal)
    if (pin) cav.defaultPin = pin
    if (seal) cav.defaultSeal = seal
    out.push(cav)
  }
  return out
}

function parseCores(v: unknown): LibraryCableCore[] | string {
  if (!Array.isArray(v)) return 'cable.cores must be an array'
  const out: LibraryCableCore[] = []
  const seen = new Set<string>()
  for (const c of v) {
    const name = isRec(c) ? optStr(c.name) : undefined
    const color = isRec(c) ? optStr(c.color) : undefined
    const g = isRec(c) && isRec(c.gauge) ? c.gauge : undefined
    const value = g ? optNum(g.value) : undefined
    const unit = g?.unit
    if (!isRec(c) || !name || !color || value === undefined || (unit !== 'mm2' && unit !== 'AWG'))
      return 'each core needs a name, a color and a gauge'
    if (seen.has(name)) return `duplicate core name "${name}"`
    seen.add(name)
    const core: LibraryCableCore = { name, color, gauge: { value, unit } }
    if (Array.isArray(c.stripes)) {
      const stripes = c.stripes.filter((x): x is string => typeof x === 'string' && x !== '')
      if (stripes.length) core.stripes = stripes
    }
    const pair = optStr(c.pair)
    if (pair) core.pair = pair
    out.push(core)
  }
  return out
}

const UNIT_KEY = /^[A-Za-z0-9_-]+$/
/** Keys the drawing uses itself: the automatic units `device` and `rest`, and `self`. */
const RESERVED_UNIT_KEYS: readonly string[] = ['device', 'rest', 'self']
const BOX_SIDES = ['top', 'bottom', 'left', 'right'] as const

const isRole = (v: unknown): v is CircuitRole => (CIRCUIT_ROLES as readonly unknown[]).includes(v)

/** The fields that a unit with this symbol does not have, as errors. Every unit has a key, a role and a symbol. */
function strayFields(u: Rec): string[] {
  const box = u.symbol === 'box'
  if (!box && !(typeof u.symbol === 'string' && Object.hasOwn(SYMBOL_PINS, u.symbol))) return []
  const own: readonly string[] = box ? BOX_SIDES : ['pins']
  return Object.keys(u)
    .filter((field) => !['key', 'role', 'symbol', ...own].includes(field))
    .map((field) => `${box ? 'a box' : `symbol '${u.symbol}'`} has no field '${field}' (it takes ${own.join(', ')})`)
}

/** A unit's symbol and its cavities: the unit without key and role, the cavities it names, what is wrong. */
function readSymbol(u: Rec): { body: Rec; cavities: string[]; problems: string[] } {
  const body: Rec = { symbol: u.symbol }
  const cavities: string[] = []
  const problems: string[] = []
  if (u.symbol === 'box') {
    for (const side of BOX_SIDES) {
      const list = u[side]
      if (list === undefined) continue
      if (!Array.isArray(list) || !list.every((c): c is string => typeof c === 'string')) {
        problems.push(`'${side}' is not a list of cavities`)
        continue
      }
      body[side] = [...list]
      cavities.push(...list)
    }
    if (cavities.length === 0 && problems.length === 0) problems.push('the box names no cavity')
  } else if (typeof u.symbol === 'string' && Object.hasOwn(SYMBOL_PINS, u.symbol)) {
    const table = SYMBOL_PINS[u.symbol as keyof typeof SYMBOL_PINS]
    const pins = isRec(u.pins) ? u.pins : {}
    for (const name of Object.keys(table))
      if (!Object.hasOwn(pins, name) || typeof pins[name] !== 'string') problems.push(`pin '${name}' is not mapped`)
    const mapped: [string, string][] = []
    for (const [name, cavity] of Object.entries(pins)) {
      if (!Object.hasOwn(table, name)) problems.push(`symbol '${u.symbol}' has no pin '${name}'`)
      else if (typeof cavity === 'string') mapped.push([name, cavity])
    }
    body.pins = Object.fromEntries(mapped)
    cavities.push(...mapped.map(([, cavity]) => cavity))
  } else {
    problems.push(`unknown symbol '${String(u.symbol)}'`)
  }
  return { body, cavities, problems }
}

/**
 * The one reading of a `circuit` block, so the lenient parser and `circuitErrors`
 * cannot disagree: what survives of it (a bad unit or role is dropped), and why.
 * `positions` are the record's cavity positions.
 */
function readCircuit(raw: unknown, positions: readonly string[]): { circuit?: LibraryCircuit; errors: string[] } {
  if (raw === undefined) return { errors: [] }
  if (!isRec(raw)) return { errors: ['circuit is not an object'] }
  const errors: string[] = []
  const units: LibraryCircuitUnit[] = []
  const keys = new Set<string>()
  const used = new Set<string>()
  if (raw.role !== undefined && !isRole(raw.role)) errors.push(`circuit: unknown role '${String(raw.role)}'`)
  if (!Array.isArray(raw.units)) errors.push('circuit: units is not a list')

  const list: unknown[] = Array.isArray(raw.units) ? raw.units : []
  list.forEach((u, i) => {
    if (!isRec(u)) {
      errors.push(`circuit unit #${i + 1}: not an object`)
      return
    }
    const key = typeof u.key === 'string' && UNIT_KEY.test(u.key) ? u.key : undefined
    const at = key ? `circuit unit '${key}'` : `circuit unit #${i + 1}`
    const problems: string[] = []
    if (!key) problems.push('needs a key of letters, digits, _ or -')
    else if (RESERVED_UNIT_KEYS.includes(key)) problems.push('the key is reserved')
    else if (keys.has(key)) problems.push('duplicate key')

    const symbol = readSymbol(u)
    problems.push(...symbol.problems)
    const own = new Set<string>()
    for (const cavity of symbol.cavities) {
      if (!positions.includes(cavity)) problems.push(`no cavity '${cavity}'`)
      else if (used.has(cavity) || own.has(cavity)) problems.push(`cavity '${cavity}' is already used`)
      own.add(cavity)
    }

    // A field it does not have, or a bad role, costs only that.
    errors.push(...[...problems, ...strayFields(u)].map((p) => `${at}: ${p}`))
    if (u.role !== undefined && !isRole(u.role)) errors.push(`${at}: unknown role '${String(u.role)}'`)
    if (!key || problems.length > 0) return
    // Only a kept unit claims its key and cavities, so of two that share, the earlier stays.
    keys.add(key)
    for (const cavity of own) used.add(cavity)
    units.push({ key, ...(isRole(u.role) ? { role: u.role } : {}), ...symbol.body } as LibraryCircuitUnit)
  })

  if (isRole(raw.role)) return { circuit: { role: raw.role, units }, errors }
  return units.length > 0 ? { circuit: { units }, errors } : { errors }
}

/** Everything wrong with a `circuit` block, one line each; `library put` refuses on any. */
export function circuitErrors(raw: unknown, positions: readonly string[]): string[] {
  return readCircuit(raw, positions).errors
}

/** The cavities that no unit of the `circuit` block names. Without units the device is one box, and none is left out. */
export function cavitiesNotInUnit({ connector }: LibraryPart): string[] {
  const units = connector?.circuit?.units ?? []
  if (!connector || units.length === 0) return []
  const named = new Set(
    units.flatMap((u) => (u.symbol === 'box' ? BOX_SIDES.flatMap((side) => u[side] ?? []) : Object.values(u.pins)))
  )
  return connector.cavities.map((c) => c.position).filter((position) => !named.has(position))
}

/**
 * Parse one library file. Never throws. `expectedStem` (the file's stem) is
 * checked against `sanitisePartNumber(partNumber)` because the stem is how the
 * picture and datasheet are found — a mismatch would orphan both.
 */
export function parseLibraryPart(
  text: string,
  expectedStem?: string
): { part: LibraryPart } | { error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { error: 'not valid JSON' }
  }
  if (!isRec(raw)) return { error: 'not a JSON object' }
  const partNumber = optStr(raw.partNumber)
  if (!partNumber) return { error: 'missing partNumber' }
  if (typeof raw.kind !== 'string' || !(PART_KINDS as readonly string[]).includes(raw.kind))
    return { error: `unknown kind "${String(raw.kind)}"` }
  const kind = raw.kind as PartKind
  if (typeof raw.description !== 'string') return { error: 'missing description' }
  if (expectedStem !== undefined && sanitisePartNumber(partNumber) !== expectedStem)
    return { error: `partNumber "${partNumber}" does not match file stem "${expectedStem}"` }

  // The file's own `libraryVersion` field is ignored and overwritten with the
  // running app's `LIBRARY_VERSION`. 1.1.0 is additive (the optional `cable`
  // block), as are 1.2.0 (the optional `connector.faceView`), 1.3.0 (the optional `picture`) and 1.4.0
  // (the optional `connector.circuit`), so no major-version gate is needed yet; add one here (read
  // `raw.libraryVersion`, refuse or migrate an incompatible major) when the format
  // first changes incompatibly.
  const part: LibraryPart = { libraryVersion: LIBRARY_VERSION, partNumber, kind, description: raw.description }
  const manufacturer = optStr(raw.manufacturer)
  const datasheetUrl = optStr(raw.datasheetUrl)
  const notes = optStr(raw.notes)
  if (manufacturer) part.manufacturer = manufacturer
  if (datasheetUrl) part.datasheetUrl = datasheetUrl
  if (notes) part.notes = notes
  // Lenient: a bad width drops the block and the photo prints at the fixed size.
  if (isRec(raw.picture)) {
    const w = optNum(raw.picture.widthMm)
    if (w !== undefined && w > 0) part.picture = { widthMm: w }
  }

  if (kind === 'connector') {
    if (!isRec(raw.connector)) return { error: 'connector kind needs a connector block' }
    const cavities = parseCavities(raw.connector.cavities)
    if (typeof cavities === 'string') return { error: cavities }
    part.connector = { cavities }
    const gender = optStr(raw.connector.gender)
    if (gender && GENDERS.includes(gender)) part.connector.gender = gender as 'male' | 'female' | 'hybrid'
    const mates = optStr(raw.connector.matesWith)
    if (mates) part.connector.matesWith = mates
    const fv = raw.connector.faceView
    // Lenient like the rest of the block: an unknown side drops the face view
    // (it would print unlabelled), a bad width drops just the width.
    if (isRec(fv) && (fv.side === 'wire' || fv.side === 'mating')) {
      part.connector.faceView = { side: fv.side }
      const w = optNum(fv.widthMm)
      if (w !== undefined && w > 0) part.connector.faceView.widthMm = w
    }
    const { circuit } = readCircuit(raw.connector.circuit, cavities.map((c) => c.position))
    if (circuit) part.connector.circuit = circuit
  }
  if (kind === 'terminal' && isRec(raw.terminal)) {
    const k = optStr(raw.terminal.kind)
    part.terminal = { kind: (k && TERMINAL_KINDS.includes(k) ? k : 'ring') as FreeTerminalKind }
    const stud = optNum(raw.terminal.studMm)
    const g = optRange(raw.terminal.gaugeMm2)
    if (stud !== undefined) part.terminal.studMm = stud
    if (g) part.terminal.gaugeMm2 = g
  }
  if (kind === 'splice' && isRec(raw.splice)) {
    const k = optStr(raw.splice.kind)
    part.splice = { kind: (k && SPLICE_KINDS.includes(k) ? k : 'butt') as SpliceKind }
    const g = optRange(raw.splice.gaugeMm2)
    if (g) part.splice.gaugeMm2 = g
  }
  if (kind === 'pin' && isRec(raw.pin)) {
    const g = optRange(raw.pin.gaugeMm2)
    if (g) part.pin = { gaugeMm2: g }
  }
  if (kind === 'wire' && isRec(raw.wire) && isRec(raw.wire.gauge)) {
    const value = optNum(raw.wire.gauge.value)
    const unit = raw.wire.gauge.unit
    if (value !== undefined && (unit === 'mm2' || unit === 'AWG')) {
      part.wire = { gauge: { value, unit } }
      const color = optStr(raw.wire.color)
      if (color) part.wire.color = color
    }
  }
  if (kind === 'cable') {
    // Lenient like connectors: a missing block is an empty core list (a 1.0.0
    // cable record, or one the form just created). The harness CLI enforces >= 1 core.
    if (!isRec(raw.cable)) part.cable = { cores: [] }
    else {
      const cores = parseCores(raw.cable.cores)
      if (typeof cores === 'string') return { error: cores }
      part.cable = { cores }
      if (isRec(raw.cable.shield)) part.cable.shield = { drain: raw.cable.shield.drain === true }
      const jacket = optStr(raw.cable.jacketColor)
      if (jacket) part.cable.jacketColor = jacket
    }
  }
  return { part }
}
