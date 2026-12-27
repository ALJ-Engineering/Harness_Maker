import { isCircuit } from './circuitLayout'
import type { Cavity, Connector, HarnessDocument, Id, Wire } from './schema'

/**
 * Things that share an id, as only a file edited by hand has them. What such a
 * file says by id could mean each of them. A formboard takes the first or the
 * last, as it always did. A PLC schematic takes none: `circuit/sameIds.ts`.
 */

/** Those of a list that have one id together, in groups of two or more. */
export function sharing<T extends { id: Id }>(list: T[]): T[][] {
  const byId = new Map<Id, T[]>()
  for (const item of list) {
    const same = byId.get(item.id)
    if (same) same.push(item)
    else byId.set(item.id, [item])
  }
  return byId.size === list.length ? [] : [...byId.values()].filter((group) => group.length > 1)
}

/** What has an id: the first in a formboard, everything in a PLC schematic. */
export function allOf<T>(doc: HarnessDocument, list: T[], is: (item: T) => boolean): T[] {
  if (isCircuit(doc)) return list.filter(is)
  const first = list.findIndex(is)
  return first < 0 ? [] : [list[first]]
}

/** `K1.A1 or K2.A1`: the names of what could be meant, or undefined for nothing. */
export const either = (names: string[]): string | undefined =>
  names.length ? [...new Set(names)].join(' or ') : undefined

/** The terminals with an id, as `allOf`, with their connectors. */
export const cavitiesOf = (doc: HarnessDocument, id: Id): { connector: Connector; cavity: Cavity }[] =>
  allOf(doc, doc.connectors, (c) => c.cavities.some((cv) => cv.id === id)).flatMap((connector) =>
    allOf(doc, connector.cavities, (cv) => cv.id === id).map((cavity) => ({ connector, cavity }))
  )

/**
 * A PLC schematic whose wires have an id each, so that the tables and the lists
 * give every wire its own number, ends and length. The first of a group keeps
 * the id. A document without such wires, or of a formboard, is returned as it is.
 */
export function withOwnWireIds(doc: HarnessDocument): HarnessDocument {
  if (!isCircuit(doc) || !sharing(doc.wires).length) return doc
  const taken = new Set(doc.wires.map((w) => w.id))
  /** The wires that had an id, as they are now. */
  const byOld = new Map<Id, Wire[]>()
  const wires = doc.wires.map((wire) => {
    const before = byOld.get(wire.id) ?? []
    let own = wire
    for (let n = 2; before.length && own.id === wire.id; n++)
      if (!taken.has(`${wire.id} (${n})`)) own = { ...wire, id: `${wire.id} (${n})` }
    taken.add(own.id)
    byOld.set(wire.id, [...before, own])
    return own
  })
  const cables = doc.cables.map((cable) => {
    const used = new Set<Wire>()
    /** Of the wires with this id one that says it is in the cable, each once. */
    const ofCable = (id: Id): Id => {
      const wire = (byOld.get(id) ?? []).find((w) => w.cableId === cable.id && !used.has(w))
      if (wire) used.add(wire)
      return wire?.id ?? id
    }
    const { coreWireIds, shield } = cable
    const cores = coreWireIds.map(ofCable)
    const drainWireId = shield?.drainWireId && ofCable(shield.drainWireId)
    return { ...cable, coreWireIds: cores, ...(shield && drainWireId ? { shield: { ...shield, drainWireId } } : {}) }
  })
  const twists = doc.twists.map((t) => ({ ...t, wireIds: t.wireIds.flatMap((id) => byOld.get(id)?.map((w) => w.id) ?? [id]) }))
  return { ...doc, wires, cables, twists }
}
