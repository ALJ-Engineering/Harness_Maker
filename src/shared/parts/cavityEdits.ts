import type { LibraryCavity, LibraryCircuit, LibraryCircuitUnit, LibraryPart } from './librarySchema'

/**
 * What the library form does to the `circuit` block of a record when its
 * cavities change. The block names them by position, so it is worked out at the
 * save, from the position that each row had at first: two names can be swapped,
 * and one half typed changes nothing.
 */

/** A cavity in the form. `was` is its position in the record the form was opened with; a new row has none. */
export type CavityRow = LibraryCavity & { was?: string }

/** A record whose cavities are such rows. */
export type RecordDraft = Omit<LibraryPart, 'connector'> & {
  connector?: Omit<NonNullable<LibraryPart['connector']>, 'cavities'> & { cavities: CavityRow[] }
}

/** A unit that a save takes out of the record, and the terminals it lost. None if the part is no connector any more. */
export interface LostUnit {
  key: string
  terminals: string[]
}

export const rowsOf = (part: LibraryPart): RecordDraft =>
  part.connector
    ? { ...part, connector: { ...part.connector, cavities: part.connector.cavities.map((c) => ({ ...c, was: c.position })) } }
    : part

const BOX_SIDES = ['top', 'bottom', 'left', 'right'] as const

/** The record to save: `draft` as edited, from the record `before` that the form was opened with. */
export function recordOf(draft: RecordDraft, before: LibraryPart): { part: LibraryPart; lost: LostUnit[] } {
  const units = before.connector?.circuit?.units ?? []
  const { connector } = draft
  // Another kind of part, or one that was another in between, has a new connector block.
  if (!connector?.circuit) {
    const cavities = connector?.cavities.map(cavityOf) ?? []
    return {
      part: { ...draft, ...(connector ? { connector: { ...connector, cavities } } : {}) } as LibraryPart,
      lost: units.map(({ key }) => ({ key, terminals: [] }))
    }
  }

  const old = new Set(before.connector?.cavities.map((c) => c.position))
  const now = new Map(connector.cavities.flatMap((c) => (c.was === undefined ? [] : [[c.was, c.position]])))
  const added = new Set(connector.cavities.flatMap((c) => (c.was === undefined ? [c.position] : [])))
  /** What a position of the record is now, or null. One it never had stays, for the save to refuse. */
  const follow = (position: string): string | null =>
    now.get(position) ?? (added.has(position) || !old.has(position) ? position : null)

  const lost: LostUnit[] = []
  const kept = connector.circuit.units.flatMap((unit): LibraryCircuitUnit[] => {
    const gone: string[] = []
    const next = (position: string): string[] => {
      const to = follow(position)
      if (to === null) gone.push(position)
      return to === null ? [] : [to]
    }
    if (unit.symbol !== 'box') {
      const pins = Object.fromEntries(Object.entries(unit.pins).flatMap(([pin, position]) => next(position).map((to) => [pin, to])))
      if (!gone.length) return [{ ...unit, pins }]
    } else {
      const box = { ...unit }
      for (const side of BOX_SIDES) {
        const list = unit[side]?.flatMap(next)
        if (list?.length) box[side] = list
        else if (unit[side]?.length) delete box[side]
      }
      if (!gone.length || BOX_SIDES.some((side) => box[side]?.length)) return [box]
    }
    lost.push({ key: unit.key, terminals: gone })
    return []
  })
  const { circuit, ...rest } = connector
  const next: LibraryCircuit = { ...circuit, units: kept }
  const cavities = connector.cavities.map(cavityOf)
  return {
    part: {
      ...draft,
      connector: { ...rest, cavities, ...(kept.length || next.role || !units.length ? { circuit: next } : {}) }
    },
    lost
  }
}

function cavityOf({ was: _, ...cavity }: CavityRow): LibraryCavity {
  return cavity
}

/** What the form says before such a save, or null. */
export function lostUnitsText(lost: LostUnit[]): string | null {
  if (!lost.length) return null
  const list = lost.map(({ key, terminals }) => `unit ${key}${terminals.length ? ` (without ${terminals.join(', ')})` : ''}`)
  return `Saving removes from the PLC schematic of this part: ${list.join(', ')}.`
}
