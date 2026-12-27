import { describe, it, expect } from 'vitest'
import { lostUnitsText, recordOf, rowsOf, type CavityRow, type RecordDraft } from './cavityEdits'
import { circuitErrors, newLibraryPart, type LibraryCircuit, type LibraryPart } from './librarySchema'

/** A contactor with a coil, a contact and a box for the rest. */
const circuit: LibraryCircuit = {
  role: 'output',
  units: [
    { key: 'coil', symbol: 'coil', pins: { '1': 'A1', '2': 'A2' } },
    { key: 'no', role: 'safety', symbol: 'no', pins: { '1': '13', '2': '14' } },
    { key: 'more', symbol: 'box', top: ['21', '22'], bottom: ['X1'] }
  ]
}
const part: LibraryPart = {
  ...newLibraryPart('connector', 'EX-CONTACTOR'),
  connector: { cavities: ['A1', 'A2', '13', '14', '21', '22', 'X1'].map((position) => ({ position })), circuit }
}

/** What is saved after the user changed the rows of the form. */
function saved(edit: (rows: CavityRow[]) => CavityRow[], from: LibraryPart = part) {
  const draft: RecordDraft = rowsOf(from)
  const result = recordOf({ ...draft, connector: { ...draft.connector!, cavities: edit(draft.connector!.cavities) } }, from)
  return { ...result, units: result.part.connector?.circuit?.units, positions: result.part.connector?.cavities.map((c) => c.position) }
}
const rename = (names: Record<string, string>) => (rows: CavityRow[]): CavityRow[] =>
  rows.map((r) => ({ ...r, position: names[r.position] ?? r.position }))
const remove = (...positions: string[]) => (rows: CavityRow[]): CavityRow[] => rows.filter((r) => !positions.includes(r.position))

describe('recordOf', () => {
  it('gives the record back when nothing was changed', () => {
    const { part: same, lost } = saved((rows) => rows)
    expect(JSON.stringify(same)).toBe(JSON.stringify(part))
    expect(lost).toEqual([])
    expect(lostUnitsText(lost)).toBeNull()
  })

  it('takes a new name along into symbols and boxes', () => {
    const { part: next, units, lost } = saved(rename({ '13': '13NO', '22': '22NC' }))
    expect(units).toEqual([
      circuit.units[0],
      { key: 'no', role: 'safety', symbol: 'no', pins: { '1': '13NO', '2': '14' } },
      { key: 'more', symbol: 'box', top: ['21', '22NC'], bottom: ['X1'] }
    ])
    expect(lost).toEqual([])
    expect(next.connector!.circuit!.role).toBe('output')
    // What the rows remember is not in the file.
    expect(next.connector!.cavities[2]).toEqual({ position: '13NO' })
    // The record of the library is not written to.
    expect(part.connector!.circuit).toEqual(circuit)
  })

  it('takes two names that are swapped', () => {
    expect(saved(rename({ '13': '14', '14': '13' })).units![1]).toEqual({ ...circuit.units[1], pins: { '1': '14', '2': '13' } })
    expect(saved(rename({ A1: '13', '13': '21', '21': 'A1' })).units).toEqual([
      { key: 'coil', symbol: 'coil', pins: { '1': '13', '2': 'A2' } },
      { ...circuit.units[1], pins: { '1': '21', '2': '14' } },
      { key: 'more', symbol: 'box', top: ['A1', '22'], bottom: ['X1'] }
    ])
  })

  it('takes a removed terminal out of a box', () => {
    const { units, lost } = saved(remove('21', 'X1'))
    expect(units![2]).toEqual({ key: 'more', symbol: 'box', top: ['22'] })
    expect(lost).toEqual([])
  })

  it('drops a symbol without all its terminals, and a box without any, and says so', () => {
    const { part: next, units, lost } = saved(remove('14', '21', '22', 'X1'))
    expect(units!.map((u) => u.key)).toEqual(['coil'])
    expect(lost).toEqual([{ key: 'no', terminals: ['14'] }, { key: 'more', terminals: ['21', '22', 'X1'] }])
    expect(lostUnitsText(lost)).toBe('Saving removes from the PLC schematic of this part: unit no (without 14), unit more (without 21, 22, X1).')
    expect(circuitErrors(next.connector!.circuit, next.connector!.cavities.map((c) => c.position))).toEqual([])
  })

  it('has no block left when every unit goes, but for its role', () => {
    expect(saved(() => []).part.connector!.circuit).toEqual({ role: 'output', units: [] })
    const plain = { ...part, connector: { ...part.connector!, circuit: { units: circuit.units } } }
    expect(saved(() => [], plain).part.connector).toEqual({ cavities: [] })
  })

  it('knows a terminal again that was removed and added', () => {
    const { units, lost } = saved((rows) => [...remove('13')(rows), { position: '13' }])
    expect(units).toEqual(circuit.units)
    expect(lost).toEqual([])
    // Another terminal with the name of a removed one is not that one.
    expect(saved((rows) => rename({ '14': '13' })(remove('13')(rows))).lost).toEqual([{ key: 'no', terminals: ['13'] }])
  })

  it('stays with a renamed terminal when a new one gets its old name', () => {
    const { units, lost } = saved((rows) => [...rename({ '13': '13NO' })(rows), { position: '13' }])
    expect(units![1]).toMatchObject({ key: 'no', pins: { '1': '13NO', '2': '14' } })
    expect(lost).toEqual([])
  })

  it('says which units go with the kind of the part', () => {
    const { part: next, lost } = recordOf({ ...newLibraryPart('terminal', 'EX-CONTACTOR') }, part)
    expect(next.connector).toBeUndefined()
    expect(lost.map((l) => l.key)).toEqual(['coil', 'no', 'more'])
    expect(lostUnitsText(lost)).toBe('Saving removes from the PLC schematic of this part: unit coil, unit no, unit more.')
  })

  it('leaves a name alone that the record did not have, so that the save is refused', () => {
    // As from "Save to library" of a harness that calls 13 another name.
    const other = { ...part, connector: { ...part.connector!, cavities: part.connector!.cavities.map((c) => (c.position === '13' ? { position: '13NO' } : c)) } }
    const { part: next, lost } = saved((rows) => rows, other)
    expect(next.connector!.circuit).toEqual(circuit)
    expect(lost).toEqual([])
    // With the old name back it fits again.
    expect(saved(rename({ '13NO': '13' }), other).part).toEqual(part)
  })
})
