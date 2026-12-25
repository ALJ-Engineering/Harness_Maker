import type { HarnessDocument, Id, WireColor } from '../model/schema'
import type { CircuitCatalog } from './units'

/** What the schematic calls a wire. */

export const colourText = ({ base, stripes }: WireColor): string => [base, ...(stripes ?? [])].join('/')

/**
 * Each cable core as `CBL1 BK`. Where the cable has another core that `BK` could
 * be, it is called by its own name, and without a clear one by its place: two
 * cores with one text could be connected the wrong way round. A second core of
 * that colour counts without a wire too, if the library record has it.
 */
export function coreNames(doc: HarnessDocument, catalog?: CircuitCatalog): Map<Id, string> {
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
    for (const core of cores) {
      const others = new Set(cores.flatMap((o) => (o === core ? [] : [o.colour, o.name, o.place])))
      const clear = [core.twice ? '' : core.colour, core.name].find((text) => text && !others.has(text))
      names.set(core.id, `${cable.name} ${clear ?? core.place}`)
    }
  }
  return names
}
