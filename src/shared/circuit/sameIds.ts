import type { EntityRef, Finding } from '../drc/types'
import { cavitiesOf, sharing, withOwnWireIds } from '../model/sameIds'
import type { Endpoint, HarnessDocument, Id, Wire } from '../model/schema'
import { listed } from './texts'

/**
 * Ids that two things of a document have. A wire that has to do with one of them
 * could go to either, or be either, so it is not drawn: a line at the wrong
 * terminal looks as right as any other.
 */

interface Body {
  id: Id
  name: string
  ref: EntityRef
}

/** The devices, splices, end marks and cables with the id of another. A placement names any of them by its id alone. */
export function bodiesWithOneId(doc: HarnessDocument): Body[][] {
  const body = (kind: EntityRef['kind'], id: Id, name: string): Body => ({ id, name, ref: { kind, id } })
  return sharing([
    ...doc.connectors.map((c) => body('connector', c.id, c.designator)),
    ...doc.splices.map((s) => body('splice', s.id, s.designator)),
    ...doc.freeTerminals.map((t) => body('freeTerminal', t.id, t.designator)),
    ...doc.cables.map((c) => body('cable', c.id, c.name))
  ])
}

/** The terminals with the id of another: that id, and their names. */
const terminalsWithOneId = (doc: HarnessDocument): { id: Id; names: string[] }[] =>
  sharing(doc.connectors.flatMap((c) => c.cavities)).map(([{ id }]) => ({
    id,
    names: cavitiesOf(doc, id).map(({ connector, cavity }) => `${connector.designator}:${cavity.position}`)
  }))

/** The wires with the id of another, as they are in `withOwnWireIds(doc)`, where the first of a group keeps it. */
function wiresWithOneId(doc: HarnessDocument): Wire[][] {
  const own = withOwnWireIds(doc).wires
  return sharing(doc.wires.map(({ id }, at) => ({ id, at }))).map((group) => group.map(({ at }) => own[at]))
}

/**
 * Why a wire cannot be drawn for the ids in the document, by its id in
 * `withOwnWireIds(doc)`. `title` is what the lists call a wire.
 */
export function unclearWires(doc: HarnessDocument, title: (wire: Wire) => string): Map<Id, string> {
  const why = new Map<Id, string>()
  for (const group of wiresWithOneId(doc))
    for (const wire of group) {
      const others = group.filter((w) => w !== wire).map(title)
      why.set(wire.id, `it has the same id as ${others.length > 1 ? 'wires' : 'wire'} ${listed(others)}`)
    }

  const terminals = new Map(terminalsWithOneId(doc).map(({ id, names }) => [id, names]))
  const bodies = new Map(bodiesWithOneId(doc).map((group) => [group[0].id, group.map((b) => b.name)]))
  const deviceOf = new Map(doc.connectors.flatMap((c) => c.cavities.map((cavity) => [cavity.id, c.id])))
  /** The names of all that an end could be, if it is more than one thing. */
  const unclear = (ep: Endpoint): string[] | undefined => {
    if (ep.type === 'splice') return bodies.get(ep.spliceId)
    if (ep.type === 'freeTerminal') return bodies.get(ep.terminalId)
    if (ep.type === 'shield') return bodies.get(ep.cableId)
    return terminals.get(ep.cavityId) ?? bodies.get(deviceOf.get(ep.cavityId) ?? '')
  }
  for (const { id, ends, cableId } of withOwnWireIds(doc).wires) {
    const names = ends.map(unclear).find(Boolean) ?? bodies.get(cableId ?? '')
    if (names && !why.has(id)) why.set(id, `${listed(names)} have the same id`)
  }
  return why
}

/** An error for each group. The terminals are one together, as a copied device has all of its own twice. */
export function sameIdFindings(doc: HarnessDocument, title: (wire: Wire) => string): Finding[] {
  const error = (what: string, refs: EntityRef[]): Finding => ({
    ruleId: 'circuit-same-id',
    severity: 'error',
    message: `${what}. Each needs an id of its own in the file.`,
    refs
  })
  const bodies = bodiesWithOneId(doc).map((group) => {
    const what = `${listed(group.map((b) => b.name))} have the same id (${group[0].id})`
    return error(`${what}, so neither they nor their wires are drawn`, group.map((b) => b.ref))
  })
  const terminals = terminalsWithOneId(doc)
  const list = terminals.map(({ names }) => listed(names)).join(', ')
  const wires = wiresWithOneId(doc).map((group) => {
    const [{ id }] = group
    return error(`Wires ${listed(group.map(title))} have the same id (${id}), so they are not drawn`, [{ kind: 'wire', id }])
  })
  return [
    ...bodies,
    ...(terminals.length
      ? [
          error(
            `Some terminals have the same id, so no wire to them is drawn: ${list}`,
            terminals.map(({ id }) => ({ kind: 'cavity', id }))
          )
        ]
      : []),
    ...wires
  ]
}
