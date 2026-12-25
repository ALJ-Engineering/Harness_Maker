import { wireRefIndex } from '../export/bom'
import { either } from '../model/sameIds'
import type { Cable, HarnessDocument, Id, Wire, WireColor } from '../model/schema'
import type { Label } from './texts'
import type { CircuitCatalog } from './units'

/** What the schematic calls a wire. */
export interface WireNames {
  /** The number of a wire, or of a core with a marker its cable and name, and then what else is known of it. */
  label(wire: Wire): Label
  /** The cable and the core where the label does not have them: they go on the other side of the wire. */
  across(wire: Wire): string | null
  /**
   * What an arrow keeps room for: the label without its number, as wide as most of that gauge. So
   * neither a colour nor a number, which finds a line of its own there, can move a wire.
   */
  usual(wire: Wire): string
  /** The cable and the core, or null. */
  core(wire: Wire): string | null
  /** The label with the cable and the core in it. */
  inFull(wire: Wire): Label
  /** Its number, or else its cable and core. Empty for a wire that no table has. */
  name(wire: Wire): string
}

/** A wire in a sentence or a list: `W12 A1:Q1 – K1:A1`. */
export const wireTitle = ({ name, from, to }: { name: string; from: string; to: string }): string =>
  `${name && `${name} `}${from} – ${to}`

const colourText = ({ base, stripes }: WireColor): string => [base, ...(stripes ?? [])].join('/')

/** `doc` has an id for each wire: `withOwnWireIds`. */
export function wireNames(doc: HarnessDocument, catalog?: CircuitCatalog): WireNames {
  const numbers = wireRefIndex(doc) // the cut list's and the wiring table's
  const cores = coreNames(doc, catalog)
  const markers = new Map<Id, string[]>()
  for (const { kind, target, text } of doc.labels)
    if (kind === 'wireMarker' && target.type === 'wire' && text.trim())
      markers.set(target.wireId, [...(markers.get(target.wireId) ?? []), text.trim()])

  const number = ({ id }: Wire): string | null => numbers.get(id) ?? null
  const core = ({ id }: Wire): string | null => cores.get(id) ?? null
  const size = ({ gauge }: Wire): string => `${gauge.value} ${gauge.unit === 'mm2' ? 'mm²' : gauge.unit}`
  /** The text of its markers, or null. One that is its number or its core stands once. */
  const marker = (wire: Wire): string | null => {
    const texts = markers.get(wire.id)
    return texts ? [...new Set(texts)].filter((t) => t !== number(wire) && t !== core(wire)).join(' / ') : null
  }
  // A marker alone on its side of a core could be read as the number of another wire.
  const inLabel = (wire: Wire): string | null => (number(wire) === null && markers.has(wire.id) ? core(wire) : null)
  const label = (wire: Wire, colour = colourText(wire.color)): Label => ({
    number: number(wire) ?? inLabel(wire),
    text: marker(wire) ?? `${colour} ${size(wire)}`
  })
  return {
    label: (wire) => label(wire),
    across: (wire) => (inLabel(wire) === null ? core(wire) : null),
    usual: (wire) => label(wire, 'BN').text,
    core,
    inFull(wire) {
      const { text } = label(wire)
      const own = core(wire)
      // `CBL1 BK` has the colour already.
      const rest = own?.endsWith(` ${colourText(wire.color)}`) ? (marker(wire) ?? size(wire)) : text
      return { number: number(wire), text: [own, rest].filter(Boolean).join(' ') }
    },
    name: (wire) => number(wire) ?? core(wire) ?? ''
  }
}

/** The wires that say they are in this cable, which does not list them. No table has a row for them. */
export const coresNotListed = (doc: HarnessDocument, { id, coreWireIds, shield }: Cable): Wire[] =>
  doc.wires.filter((w) => w.cableId === id && !coreWireIds.includes(w.id) && shield?.drainWireId !== w.id)

/**
 * Each cable core as `CBL1 BK`, and the drain wire as `CBL1 drain`. Where the cable
 * has another core that `BK` could be, a core is called by its own name, and without
 * a clear one by its place: two cores with one text could be connected the wrong way
 * round. So could `core 2` and a core with the name `2`, and then the place is written
 * out. A second core of that colour counts without a wire too, if the library record
 * has it. A wire is in the cable it says, listed there or not, as in the wiring table.
 * One that says none gets the names of all that list it.
 */
function coreNames(doc: HarnessDocument, catalog?: CircuitCatalog): Map<Id, string> {
  const wires = new Map(doc.wires.map((w) => [w.id, w]))
  const names = new Map<Id, string[]>()
  for (const cable of doc.cables) {
    const add = (id: Id, name: string): void => {
      if ((wires.get(id)?.cableId ?? cable.id) === cable.id) names.set(id, [...(names.get(id) ?? []), name])
    }
    const inRecord = (cable.part && catalog?.part(cable.part.partNumber)?.cable?.cores) ?? []
    const listed = cable.coreWireIds.map((id, i) => ({ id, number: i + 1, place: `core ${i + 1}` }))
    const others = coresNotListed(doc, cable).map(({ id }, i) => ({ id, number: NaN, place: `not listed ${i + 1}` }))
    const cores = [...listed, ...others].map(({ id, number, place }) => {
      const wire = wires.get(id)
      const colour = wire ? colourText(wire.color) : ''
      const twice = inRecord.filter((c) => colourText({ base: c.color, stripes: c.stripes }) === colour).length > 1
      const name = wire?.coreName?.trim() ?? ''
      return { id, number, colour, twice, name, place, inWords: `${name || 'unnamed'}, ${place.replace('core', 'place')}` }
    })
    const hasNumber = (name: string, n: number): boolean => (name.match(/\d+/g) ?? []).some((digits) => Number(digits) === n)
    const drain = cable.shield?.drainWireId
    if (drain && !cable.coreWireIds.includes(drain)) add(drain, `${cable.name} drain`)
    for (const core of cores) {
      const rest = cores.filter((o) => o !== core)
      const taken = new Set(['drain', ...rest.flatMap((o) => [o.colour, o.name, o.place, o.inWords])])
      const clear = [core.twice ? '' : core.colour, core.name].find((text) => text && !taken.has(text))
      const place = rest.some((o) => hasNumber(o.name, core.number)) ? core.inWords : core.place
      add(core.id, `${cable.name} ${clear ?? place}`)
    }
  }
  return new Map([...names].map(([id, list]) => [id, either(list)!]))
}
