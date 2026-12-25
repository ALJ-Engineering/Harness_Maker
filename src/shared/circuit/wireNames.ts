import { wireRefIndex } from '../export/bom'
import type { HarnessDocument, Id, Wire, WireColor } from '../model/schema'
import type { Label } from './texts'
import type { CircuitCatalog } from './units'

/** What the schematic calls a wire. */
export interface WireNames {
  label(wire: Wire): Label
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
  /** The text of its markers, or null. One that is the number stands once. */
  const marker = (wire: Wire): string | null => {
    const texts = markers.get(wire.id)
    return texts ? [...new Set(texts)].filter((t) => t !== number(wire)).join(' / ') : null
  }
  const label = (wire: Wire, colour = colourText(wire.color)): Label => ({
    number: number(wire),
    text: marker(wire) ?? `${colour} ${size(wire)}`
  })
  return {
    label: (wire) => label(wire),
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

/**
 * Each cable core as `CBL1 BK`, and the drain wire as `CBL1 drain`. Where the cable
 * has another core that `BK` could be, a core is called by its own name, and without
 * a clear one by its place: two cores with one text could be connected the wrong way
 * round. A second core of that colour counts without a wire too, if the library
 * record has it.
 */
function coreNames(doc: HarnessDocument, catalog?: CircuitCatalog): Map<Id, string> {
  const wires = new Map(doc.wires.map((w) => [w.id, w]))
  const names = new Map<Id, string>()
  for (const cable of doc.cables) {
    const inRecord = (cable.part && catalog?.part(cable.part.partNumber)?.cable?.cores) ?? []
    const cores = cable.coreWireIds.map((id, i) => {
      const wire = wires.get(id)
      const colour = wire ? colourText(wire.color) : ''
      const twice = inRecord.filter((c) => colourText({ base: c.color, stripes: c.stripes }) === colour).length > 1
      return { id, colour, twice, name: wire?.coreName?.trim() ?? '', place: `core ${i + 1}` }
    })
    const drain = cable.shield?.drainWireId
    if (drain) names.set(drain, `${cable.name} drain`)
    for (const core of cores) {
      const others = new Set(['drain', ...cores.flatMap((o) => (o === core ? [] : [o.colour, o.name, o.place]))])
      const clear = [core.twice ? '' : core.colour, core.name].find((text) => text && !others.has(text))
      names.set(core.id, `${cable.name} ${clear ?? core.place}`)
    }
  }
  return names
}
