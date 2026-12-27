import type { EntityRef, Finding, Severity } from '../drc/types'
import { wireRefIndex } from '../export/bom'
import { CELL_COLUMNS, CELL_ROWS } from '../model/circuitLayout'
import { endpointHandleId } from '../model/endpoints'
import { computeNets } from '../model/nets'
import { sharing, withOwnWireIds } from '../model/sameIds'
import type { HarnessDocument, Id, Rail, Wire } from '../model/schema'
import { bodyOf } from '../print/names'
import { circuitEmptyReason, wireEndName, type CircuitResult, type Reader } from './layout'
import { sameIdFindings } from './sameIds'
import { CONTACT_SYMBOLS, OPERATED_SYMBOLS } from './symbols/pins'
import { listed } from './texts'
import { unitTitle } from './units'
import { railRefs, unitRef, wireRef } from './whole'
import { coresNotListed, wireTitle } from './wireNames'
import { unplacedUnits } from './wires'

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

/** Without those that are the same as one before. */
const once = <T>(list: T[]): T[] => [...new Map(list.map((item) => [JSON.stringify(item), item])).values()]

export function circuitFindings(doc: HarnessDocument, result: CircuitResult, reader?: Reader): Finding[] {
  const title = (wire: Wire): string => {
    const [from, to] = wire.ends.map((ep) => wireEndName(doc, ep))
    return wireTitle({ name: result.wire.name(wire), from, to })
  }
  const sameIds = sameIdFindings(doc, title)
  // Before there is a layout every wire would be a line, and none of them says what to do.
  const empty = circuitEmptyReason(doc, reader)
  if (empty !== null) return [...sameIds, ...(doc.wires.length ? [finding('wire-not-drawn', 'error', empty, [])] : [])]
  return [
    ...sameIds,
    ...railNets(doc),
    // Before the wires that are not drawn for it.
    ...unknownUnits(doc, result),
    ...result.notDrawn.map((n) =>
      finding('wire-not-drawn', 'error', `Wire ${wireTitle(n)} is not drawn: ${n.reason}`, [{ kind: 'wire', id: n.wireId }])
    ),
    ...unitsNotPlaced(doc, result),
    ...sheetNotes(result, 'conflict', 'cell-conflict'),
    ...sheetNotes(result, undefined, 'crowded'),
    ...contactsWithoutCoil(doc, result),
    ...strayCores(doc, title),
    ...takenNumbers(doc, result),
    ...sameNames(doc)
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

/** Units without wires are in the coil tables, or their terminals in `runDrc`. */
function unitsNotPlaced(doc: HarnessDocument, { units }: CircuitResult): Finding[] {
  return unplacedUnits(doc, units).map((u) => {
    const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`
    const size = `${count(u.cols, 'column')} and ${count(u.rows, 'row')}`
    const why =
      u.cols > CELL_COLUMNS || u.rows > CELL_ROWS
        ? `is too big for a sheet: it takes ${size}, and a sheet has ${CELL_COLUMNS} and ${CELL_ROWS}`
        : 'has wires, but no place on a sheet'
    return finding('unit-not-placed', 'warning', `${unitTitle(u)} ${why}`, [unitRef(doc, u)])
  })
}

/** The devices with a placement of a unit they do not have, as when their record is missing or was changed. */
function unknownUnits(doc: HarnessDocument, { units }: CircuitResult): Finding[] {
  const unknown = new Map<Id, string[]>()
  for (const { ownerId, unit } of doc.circuit?.placements ?? [])
    if (!units.get(ownerId, unit) && !units.unclear.has(ownerId)) unknown.set(ownerId, [...(unknown.get(ownerId) ?? []), unit])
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
  return sheets.flatMap(({ number, notes }) =>
    once(notes.filter((n) => n.kind === kind)).map((n) => finding(rule, 'warning', `Sheet ${number}: ${n.text}`, n.refs))
  )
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

/**
 * The wires that no table has a row for: their cable is there, and does not list them.
 * One with the id of another wire has its error already.
 */
function strayCores(given: HarnessDocument, title: (wire: Wire) => string): Finding[] {
  const doc = withOwnWireIds(given)
  const same = new Set(sharing(given.wires).flat())
  const known = new Set(doc.wires.filter((_, i) => !same.has(given.wires[i])))
  return doc.cables.flatMap((cable) =>
    coresNotListed(doc, cable).filter((w) => known.has(w)).map((wire) => {
      const why = `says that it is in cable ${cable.name}, which does not list it, so it is not in the wiring table`
      return finding('core-not-listed', 'error', `Wire ${title(wire)} ${why}`, [wireRef(wire), { kind: 'cable', id: cable.id }])
    })
  )
}

/** As a person compares two names. */
const plain = (text: string): string => text.trim().toLowerCase()

/** The cables and markers with the number of another wire: on the sheets, `W7 BK` of a cable W7 looks like wire W7. */
function takenNumbers(given: HarnessDocument, { wire: names }: CircuitResult): Finding[] {
  const doc = withOwnWireIds(given)
  const byId = new Map(doc.wires.map((w) => [w.id, w]))
  const numbers = wireRefIndex(doc)
  const byNumber = new Map([...numbers].map(([id, number]) => [plain(number), byId.get(id)!]))
  const ends = (wire: Wire): string => wire.ends.map((ep) => wireEndName(doc, ep)).join(' – ')

  const cables = doc.cables.flatMap(({ id, name }) => {
    const wire = byNumber.get(plain(name))
    if (!wire) return []
    const message = `Cable ${name.trim()} has the same name as wire ${numbers.get(wire.id)} (${ends(wire)}).`
    return [finding('wire-number-taken', 'warning', message, [{ kind: 'cable', id }, wireRef(wire)])]
  })
  const markers = doc.labels.flatMap(({ kind, target, text }) => {
    const on = kind === 'wireMarker' && target.type === 'wire' ? byId.get(target.wireId) : undefined
    const wire = byNumber.get(plain(text))
    if (!on || !wire || wire === on) return []
    const message = `The marker ${text.trim()} on ${names.name(on) || ends(on)} is the number of another wire (${ends(wire)}).`
    return [finding('wire-number-taken', 'warning', message, [wireRef(on), wireRef(wire)])]
  })
  // The sheets print two equal markers of a wire once.
  return [...cables, ...once(markers)]
}

/** The names that two cables or two rails have, and the rails without one. */
function sameNames(doc: HarnessDocument): Finding[] {
  const same = <T extends { name: string }>(list: T[]): T[][] => {
    const byName = new Map<string, T[]>()
    for (const item of list) byName.set(plain(item.name), [...(byName.get(plain(item.name)) ?? []), item])
    return [...byName.values()].filter((group) => group.length > 1)
  }
  const cables = same(doc.cables).map((group) => {
    const name = group[0].name.trim()
    const message = `${group.length} cables ${name ? `are called ${name}` : 'have no name'}, so their cores have the same names on the sheets`
    return finding('same-name', 'warning', message, group.map(({ id }) => ({ kind: 'cable', id })))
  })
  const all = doc.circuit?.rails ?? []
  const splices = (rail: Rail): string => listed(rail.spliceIds.map((id) => bodyOf(doc, id)?.name ?? id))
  const rails = same(all.filter((r) => plain(r.name))).map((group) => {
    const which = group.map((rail) => `the one with ${splices(rail)}`).join(', ')
    return finding('same-name', 'warning', `${group.length} rails are called ${group[0].name.trim()}: ${which}`, group.flatMap(railRefs))
  })
  const nameless = all
    .filter((r) => !plain(r.name))
    .map((rail) => finding('rail-without-name', 'warning', `The rail with ${splices(rail)} has no name on the sheets`, railRefs(rail)))
  return [...cables, ...rails, ...nameless]
}
