import type { DrawingType, Gauge } from '@shared/model/schema'

/**
 * One operation of an `apply` batch. Bodies, wires and cables are named by
 * designator / cable name and end references (`refs.ts`), never by id.
 */
export type Op =
  | { op: 'place'; kind: 'connector' | 'terminal' | 'splice'; partNumber: string; designator?: string; landsOn?: string }
  | { op: 'wire'; from: string; to: string; partNumber: string; color: string; gauge?: Gauge }
  | {
      op: 'cable'
      partNumber: string
      name: string
      cores: { core: string; from: string; to: string }[]
      drain?: { end: 'a' | 'b'; to: string }
    }
  | { op: 'cavity'; at: string; status: 'empty' | 'plugged' | 'populated'; plugPartNumber?: string }
  | { op: 'accessory'; at: string; partNumber: string; count?: number }
  | { op: 'set-wire'; from: string; to: string; color?: string; partNumber?: string }
  | { op: 'unwire'; from: string; to: string }
  | { op: 'remove'; ref: string }
  | { op: 'twist'; wires: WireRef[]; layLengthMm?: number; startFraction?: number; endFraction?: number }
  | { op: 'untwist'; wires: WireRef[] }
  | CircuitOp

/**
 * The ops on the PLC schematic: rails by splice designators, units by name
 * (`parseUnitRef`). Sheets are counted from 1, columns and rows from 0.
 */
type CircuitOp =
  | { op: 'drawing-type'; type: DrawingType }
  | { op: 'rail'; name: string; side?: 'top' | 'bottom'; splices: string[] }
  | { op: 'circuit-generate' }
  | { op: 'circuit-place'; unit: string; sheet: number; column: number; row: number }
  /** Exactly one of the two. */
  | { op: 'circuit-unplace'; unit?: string; all?: true }
  | { op: 'circuit-sheet'; sheet: number; title?: string; moveTo?: number; remove?: true }

/** A plain wire named by its two ends, as `set-wire` / `unwire` name it. */
export type WireRef = { from: string; to: string }

export type OpName = Op['op']

type Rec = Record<string, unknown>
export const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Field spec: required / optional, and a validator returning an error or null. */
export type Check = (v: unknown) => string | null
/** A field: required or optional, and its check. */
export type FieldSpec = [required: boolean, Check]
export const str: Check = (v) => (typeof v === 'string' && v.trim() !== '' ? null : 'must be a non-empty string')
export const oneOf =
  (...xs: string[]): Check =>
  (v) =>
    typeof v === 'string' && xs.includes(v) ? null : `must be one of ${xs.map((x) => `'${x}'`).join(', ')}`
const gauge: Check = (v) =>
  isRec(v) && typeof v.value === 'number' && Number.isFinite(v.value) && v.value > 0 && (v.unit === 'mm2' || v.unit === 'AWG') &&
  Object.keys(v).every((k) => k === 'value' || k === 'unit')
    ? null
    : "must be { value: <number>, unit: 'mm2' | 'AWG' }"
export const obj =
  (fields: Record<string, FieldSpec>): Check =>
  (v) => {
    if (!isRec(v)) return 'must be an object'
    return checkFields(v, fields)
  }
const cores: Check = (v) => {
  if (!Array.isArray(v) || v.length === 0) return 'must be a non-empty array'
  const each = obj({ core: [true, str], from: [true, str], to: [true, str] })
  for (let i = 0; i < v.length; i++) {
    const e = each(v[i])
    if (e) return `[${i}] ${e}`
  }
  return null
}

const wireRefs =
  (min: number): Check =>
  (v) => {
    if (!Array.isArray(v) || v.length < min) return `must be an array of at least ${min} { from, to }`
    const each = obj({ from: [true, str], to: [true, str] })
    for (let i = 0; i < v.length; i++) {
      const e = each(v[i])
      if (e) return `[${i}] ${e}`
    }
    return null
  }
const positive: Check = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? null : 'must be a number > 0')
const count: Check = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? null : 'must be a whole number >= 0')
const whole: Check = (v) => (Number.isInteger(v) ? null : 'must be a whole number')
export const text: Check = (v) => (typeof v === 'string' ? null : 'must be a string')
const isTrue: Check = (v) => (v === true ? null : 'must be true, or left out')
const splices: Check = (v) =>
  Array.isArray(v) && v.every((x) => str(x) === null) ? null : 'must be an array of splice designators'
const fraction: Check = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? null : 'must be a number from 0 to 1'

function checkFields(v: Rec, fields: Record<string, FieldSpec>): string | null {
  for (const k of Object.keys(v)) if (!(k in fields)) return `unknown field '${k}'`
  for (const [k, [required, check]] of Object.entries(fields)) {
    if (v[k] === undefined) {
      if (required) return `missing '${k}'`
      continue
    }
    const e = check(v[k])
    if (e) return `'${k}' ${e}`
  }
  return null
}

/** The grammar's field table — also what the app's MCP `apply_ops` JSON Schema is checked against. */
export const SPECS: Record<OpName, Record<string, FieldSpec>> = {
  place: {
    kind: [true, oneOf('connector', 'terminal', 'splice')],
    partNumber: [true, str],
    designator: [false, str],
    landsOn: [false, str]
  },
  wire: { from: [true, str], to: [true, str], partNumber: [true, str], color: [true, str], gauge: [false, gauge] },
  cable: {
    partNumber: [true, str],
    name: [true, str],
    cores: [true, cores],
    drain: [false, obj({ end: [true, oneOf('a', 'b')], to: [true, str] })]
  },
  cavity: { at: [true, str], status: [true, oneOf('empty', 'plugged', 'populated')], plugPartNumber: [false, str] },
  accessory: { at: [true, str], partNumber: [true, str], count: [false, count] },
  'set-wire': { from: [true, str], to: [true, str], color: [false, str], partNumber: [false, str] },
  unwire: { from: [true, str], to: [true, str] },
  remove: { ref: [true, str] },
  twist: { wires: [true, wireRefs(2)], layLengthMm: [false, positive], startFraction: [false, fraction], endFraction: [false, fraction] },
  untwist: { wires: [true, wireRefs(1)] },
  'drawing-type': { type: [true, oneOf('formboard', 'circuit')] },
  rail: { name: [true, str], side: [false, oneOf('top', 'bottom')], splices: [true, splices] },
  'circuit-generate': {},
  // Which sheets and cells there are depends on the document and the unit, so the plan says that.
  'circuit-place': { unit: [true, str], sheet: [true, whole], column: [true, whole], row: [true, whole] },
  'circuit-unplace': { unit: [false, str], all: [false, isTrue] },
  'circuit-sheet': { sheet: [true, whole], title: [false, text], moveTo: [false, whole], remove: [false, isTrue] }
}

/** Shape-check a JSON batch (an array of ops). Semantics are `applyOps`'s job. */
export function parseOps(json: unknown): Op[] | { error: string } {
  return parseBatch<Op>(json, SPECS)
}

/**
 * Shape-check an array of `{ op, ...fields }` against a field table: unknown op names and
 * unknown fields are refused, and the first problem is reported as `op #N (name): …`. Shared
 * with the app's MCP layout grammar so both read the same way.
 */
export function parseBatch<T>(json: unknown, specs: Record<string, Record<string, FieldSpec>>): T[] | { error: string } {
  if (!Array.isArray(json)) return { error: 'the batch must be a JSON array of operations' }
  const out: T[] = []
  for (let i = 0; i < json.length; i++) {
    const raw = json[i]
    const at = `op #${i + 1}`
    if (!isRec(raw)) return { error: `${at}: must be an object` }
    const name = raw.op
    if (typeof name !== 'string' || !(name in specs))
      return { error: `${at}: 'op' must be one of ${Object.keys(specs).join(', ')}` }
    const { op: _op, ...rest } = raw
    const e = checkFields(rest, specs[name])
    if (e) return { error: `${at} (${name}): ${e}` }
    out.push(raw as unknown as T)
  }
  return out
}
