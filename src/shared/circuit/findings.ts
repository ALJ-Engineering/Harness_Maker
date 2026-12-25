import type { EntityRef, Finding, Severity } from '../drc/types'
import { CELL_COLUMNS, CELL_ROWS } from '../model/circuitLayout'
import { endpointHandleId } from '../model/endpoints'
import { computeNets } from '../model/nets'
import type { HarnessDocument, Id, Rail } from '../model/schema'
import { bodyOf } from '../print/names'
import { unitName } from './edit'
import { circuitEmptyReason, type CircuitResult } from './layout'
import { CONTACT_SYMBOLS, OPERATED_SYMBOLS } from './symbols/pins'
import { railRefs, unitRef } from './whole'

/**
 * What is wrong with a PLC schematic: its rails, what is not drawn, and what the
 * pages do not say themselves. One line per problem, so that a wire that is not
 * drawn does not get lost among them. Terminals without a wire are in `runDrc`,
 * as they are no matter of the drawing.
 */

const finding = (rule: string, severity: Severity, message: string, refs: EntityRef[]): Finding => ({
  ruleId: `circuit-${rule}`,
  severity,
  message,
  refs
})

/** `a`, `a and b`, `a, b and c`. */
const listed = (names: string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

export function circuitFindings(doc: HarnessDocument, result: CircuitResult): Finding[] {
  // Before there is a layout every wire would be a line, and none of them says what to do.
  const empty = circuitEmptyReason(doc)
  if (empty !== null) return doc.wires.length ? [finding('wire-not-drawn', 'error', empty, [])] : []
  return [
    ...railNets(doc),
    ...result.notDrawn.map(({ wireId, from, to, reason }) =>
      finding('wire-not-drawn', 'error', `Wire ${from} – ${to} is not drawn: ${reason}`, [{ kind: 'wire', id: wireId }])
    ),
    ...unplacedUnits(doc, result),
    ...unknownUnits(doc, result),
    ...sheetNotes(result, 'conflict', 'cell-conflict'),
    ...sheetNotes(result, undefined, 'crowded'),
    ...contactsWithoutCoil(doc, result)
  ]
}

/** A rail is printed as one line with one name, so it has to be one net of its own. */
function railNets(doc: HarnessDocument): Finding[] {
  const rails = doc.circuit?.rails ?? []
  const nets = computeNets(doc)
  const netOf = new Map(nets.flatMap((net) => net.endpointKeys.map((key) => [key, net])))
  const at = (spliceId: Id): unknown => netOf.get(endpointHandleId({ type: 'splice', spliceId })) ?? spliceId
  const names = (ids: Id[]): string[] => ids.map((id) => bodyOf(doc, id)?.name ?? id)

  const split = rails.flatMap((rail) => {
    const parts = new Map<unknown, Id[]>()
    for (const id of rail.spliceIds) parts.set(at(id), [...(parts.get(at(id)) ?? []), id])
    if (parts.size < 2) return []
    const list = [...parts.values()].map((ids) => names(ids).join(', ')).join('; ')
    const message = `Rail ${rail.name} is drawn as one line, but no wire connects its ${parts.size} parts: ${list}`
    return [finding('rail-split', 'error', message, railRefs(rail))]
  })
  const joined = nets.flatMap((net) => {
    const on = rails.flatMap((rail): Rail[] => {
      const spliceIds = rail.spliceIds.filter((id) => at(id) === net)
      return spliceIds.length ? [{ ...rail, spliceIds }] : []
    })
    if (on.length < 2) return []
    const splices = listed(on.flatMap((rail) => names(rail.spliceIds)))
    const message = `Rails ${listed(on.map((rail) => rail.name))} are connected to each other: ${splices} are on one net`
    return [finding('rails-joined', 'error', message, on.flatMap(railRefs))]
  })
  return [...split, ...joined]
}

/** The units with a wire and no cell. Those without wires are in the coil tables, or their terminals in `runDrc`. */
function unplacedUnits(doc: HarnessDocument, { units, sheets }: CircuitResult): Finding[] {
  const placed = new Set(sheets.flatMap((s) => s.units.map((u) => u.unit)))
  const wired = new Set(doc.wires.flatMap((w) => w.ends.map(endpointHandleId)))
  return units.list
    .filter((u) => !placed.has(u) && u.pins.some((p) => p.endpoint && wired.has(endpointHandleId(p.endpoint))))
    .map((u) => {
      const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`
      const size = `${count(u.cols, 'column')} and ${count(u.rows, 'row')}`
      const why =
        u.cols > CELL_COLUMNS || u.rows > CELL_ROWS
          ? `is too big for a sheet: it takes ${size}, and a sheet has ${CELL_COLUMNS} and ${CELL_ROWS}`
          : 'has wires, but no place on a sheet'
      return finding('unit-not-placed', 'warning', `${unitName(u.designator, u.key)} ${why}`, [unitRef(doc, u)])
    })
}

/** The devices with a placement of a unit they do not have, as when their record is missing or was changed. */
function unknownUnits(doc: HarnessDocument, { units }: CircuitResult): Finding[] {
  const unknown = new Map<Id, string[]>()
  for (const { ownerId, unit } of doc.circuit?.placements ?? [])
    if (!units.get(ownerId, unit)) unknown.set(ownerId, [...(unknown.get(ownerId) ?? []), unit])
  const noRecord = new Set(units.missingRecords.map((m) => m.ownerId))
  return [...doc.connectors, ...doc.splices, ...doc.freeTerminals, ...doc.cables].flatMap((entity) => {
    const keys = unknown.get(entity.id)
    if (!keys) return []
    const { name, ref } = bodyOf(doc, entity.id)!
    const partNumber = 'housing' in entity ? entity.housing?.partNumber : undefined
    const place = `nothing is drawn in ${keys.length > 1 ? 'their places' : 'its place'}`
    let what = `there is no unit ${listed(keys)}, so ${place}`
    if (noRecord.has(entity.id)) what = `the library has no record of ${partNumber}, so it is drawn as a plain box`
    else if (partNumber) what = `${partNumber} has no ${keys.length > 1 ? 'units' : 'unit'} ${listed(keys)}, so ${place}`
    else if (ref.kind === 'connector') what = 'it has no part number, so it is drawn as a plain box'
    else if (ref.kind === 'cable')
      what = `${listed(keys.map((k) => k.replace(':', ' ')))} ${keys.length > 1 ? 'have' : 'has'} no wire, so ${place}`
    return [finding('unknown-unit', 'warning', `${name}: ${what}`, [ref])]
  })
}

/**
 * What the sheets have to say, but for the wires that are not drawn: these are in
 * `notDrawn`. The two arrows of a wire can give the same note, which is one finding.
 */
function sheetNotes({ sheets }: CircuitResult, kind: 'conflict' | undefined, rule: string): Finding[] {
  return sheets.flatMap(({ number, notes }) => {
    const once = new Map(notes.filter((n) => n.kind === kind).map((n) => [JSON.stringify([n.text, n.refs]), n]))
    return [...once.values()].map((n) => finding(rule, 'warning', `Sheet ${number}: ${n.text}`, n.refs))
  })
}

/** The devices whose record has contacts, and nothing that switches them. */
function contactsWithoutCoil(doc: HarnessDocument, { units }: CircuitResult): Finding[] {
  return doc.connectors.flatMap(({ id, designator, housing }) => {
    // `rest` is what the record left over.
    const symbols = units.list.filter((u) => u.ownerId === id && u.key !== 'rest').map((u) => u.symbol)
    const has = (some: readonly string[]): boolean => symbols.some((s) => some.includes(s))
    if (!has(CONTACT_SYMBOLS) || has(['coil', 'box', ...OPERATED_SYMBOLS])) return []
    const what = `${housing?.partNumber} has contacts but no coil or box, so the drawing cannot say what switches them`
    return [finding('contact-without-coil', 'warning', `${designator}: ${what}`, [{ kind: 'connector', id }])]
  })
}
