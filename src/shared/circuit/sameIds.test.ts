import { describe, it, expect } from 'vitest'
import type { HarnessDocument } from '../model/schema'
import { runDrc } from '../drc'
import { computeBom, computeCutList } from '../export/bom'
import { drawingFindings } from '../print/drawingFindings'
import { buildDrawingSet, type DrawingSetOutput } from '../print/drawingSet'
import { sheetMm } from '../print/sheet'
import { cutlistTable, wiringTable } from '../print/tableData'
import type { Cell } from '../print/tables'
import { circuitFixture, generatedFixture } from './fixture'
import { planGenerate } from './generate'
import { layoutCircuit, type CircuitResult } from './layout'
import { resolveUnits } from './units'
import { wireTitle } from './wireNames'

/** Ids that two things have: only a file edited by hand holds them, and then every reference could mean either. */

const { doc: original, catalog } = generatedFixture()
const COUNT = original.wires.length

/** The generated fixture with a change. */
function changed(edit: (doc: HarnessDocument) => void): HarnessDocument {
  const doc = structuredClone(original)
  edit(doc)
  return doc
}

const cellText = (cell: Cell): string => (typeof cell === 'string' ? cell : cell.text)
const drawnWires = ({ sheets }: CircuitResult): Set<string> =>
  new Set(sheets.flatMap((s) => [...s.wires.map((w) => w.wireId), ...s.links.map((l) => l.wireId)]))
const said = (doc: HarnessDocument, rule: string): string[] =>
  drawingFindings(doc, { catalog })
    .filter((f) => f.ruleId === `circuit-${rule}`)
    .map((f) => `${f.severity}: ${f.message}`)
/** The printed text of the list `Not drawn`. */
const printedList = ({ parts }: DrawingSetOutput): string =>
  parts[0].pages
    .filter((p) => p.section === 'Not drawn')
    .map((p) => p.svg.replace(/<[^>]+>/g, '\n').replace(/\n+/g, ' '))
    .join(' ')

/** Everything the app and the export compute. */
function everything(doc: HarnessDocument): { result: CircuitResult; set: DrawingSetOutput } {
  const result = layoutCircuit(doc, catalog)
  runDrc(doc, catalog)
  return { result, set: buildDrawingSet(doc, sheetMm(doc.drawing.sheet), {}, {}, catalog, result) }
}

/** What is left out, after a check that it is on paper too and that the rest is drawn. */
function notDrawn(doc: HarnessDocument): string[] {
  const { result, set } = everything(doc)
  const list = printedList(set)
  for (const wire of result.notDrawn) expect(list).toContain(wireTitle(wire))
  expect(set.notDrawn).toHaveLength(result.notDrawn.length)
  expect(drawnWires(result).size).toBe(doc.wires.length - result.notDrawn.length)
  return result.notDrawn.map((n) => `${wireTitle(n)}: ${n.reason}`)
}

describe('two wires with one id', () => {
  const nameOf = (at: number, side: 0 | 1): string => {
    const ep = original.wires[at].ends[side]
    if (ep.type === 'splice') return ep.spliceId.replace('splice-', '')
    if (ep.type === 'shield') return `CBL1 shield ${ep.end}`
    return ep.type === 'cavity' ? ep.cavityId.replace('cav-', '').replace('-', ':') : '?'
  }
  const ends = (at: number): string => `${nameOf(at, 0)} – ${nameOf(at, 1)}`

  it('leaves out both and says so, for every pair of the fixture', { timeout: 60_000 }, () => {
    let pairs = 0
    for (let i = 0; i < COUNT; i++)
      for (let j = 0; j < COUNT; j++) {
        if (i === j) continue
        pairs++
        const { id } = original.wires[i]
        const doc = { ...original, wires: original.wires.map((w, k) => (k === j ? { ...w, id } : w)) }
        const what = `w${j + 1} with the id of w${i + 1}`
        const { result, set } = everything(doc)
        // Each stands there with its own ends, and nothing else does.
        expect(result.notDrawn.map((n) => `${n.from} – ${n.to}`), what).toEqual([Math.min(i, j), Math.max(i, j)].map(ends))
        const findings = drawingFindings(doc, { circuit: result })
        const [list, errors] = [printedList(set), findings.filter((f) => f.ruleId === 'circuit-same-id')]
        expect(errors.map((f) => f.severity), what).toEqual(['error'])
        // Nothing but what follows from it.
        expect(findings.filter((f) => !['circuit-same-id', 'circuit-wire-not-drawn'].includes(f.ruleId)), what).toEqual([])
        for (const [one, other] of [[i, j], [j, i]]) {
          const { reason } = result.notDrawn.find((n) => `${n.from} – ${n.to}` === ends(one))!
          expect(reason, what).toMatch(/^it has the same id as wire /)
          expect(reason, what).toContain(ends(other))
          expect(list, what).toContain(ends(one))
          expect(errors[0].message, what).toContain(ends(one))
        }
        expect(drawnWires(result).size, what).toBe(COUNT - 2)
        expect(drawnWires(result).has(id), what).toBe(false)
      }
    expect(pairs).toBe(1056)
  })

  it('draws the others as if the two were not there', () => {
    const doc = changed((d) => void (d.wires[25].id = d.wires[26].id))
    const without = changed((d) => void d.wires.splice(25, 2))
    const lines = (d: HarnessDocument): unknown => layoutCircuit(d, catalog).sheets.map((s) => [s.wires, s.dots, s.rails, s.links])
    expect(lines(doc)).toEqual(lines(without))
  })

  it('calls each by its own number, in the list, the finding and the tables', () => {
    const typed = (d: HarnessDocument): void => {
      for (const [i, mm] of [100, 250].entries()) Object.assign(d.wires[i], { specifiedLengthMm: mm, spec: { partNumber: 'EX-WIRE' } })
    }
    const doc = changed((d) => {
      typed(d)
      d.wires[1].id = 'w1'
    })
    expect(notDrawn(doc)).toEqual([
      'W1 XL1 – Q1:1: it has the same id as wire W2 XL2 – Q1:3',
      'W2 XL2 – Q1:3: it has the same id as wire W1 XL1 – Q1:1'
    ])
    // The id of the document, to select them by.
    expect(layoutCircuit(doc, catalog).notDrawn.map((n) => n.wireId)).toEqual(['w1', 'w1'])
    expect(said(doc, 'same-id')).toEqual([
      'error: Wires W1 XL1 – Q1:1 and W2 XL2 – Q1:3 have the same id (w1), so they are not drawn. Each needs an id of its own in the file.'
    ])
    for (const table of [wiringTable, cutlistTable]) expect(table(doc)).toEqual(table(changed(typed)))
    expect(cellText(wiringTable(doc).rows[1].length)).toBe('250 mm*')
    expect(computeCutList(doc).slice(0, 2).map((r) => [r.ref, r.lengthMm])).toEqual([['W1', 100], ['W2', 250]])
    expect(computeBom(doc).find((l) => l.partNumber === 'EX-WIRE')).toMatchObject({ quantity: 2, lengthMm: 350 })
  })

  it('has both in a twist of one of them', () => {
    const doc = changed((d) => {
      d.twists = [{ id: 't1', wireIds: ['w1', 'w4'], span: { segmentIds: [] } }]
      d.wires[1].id = 'w1'
    })
    expect(wiringTable(doc).rows.slice(0, 4).map((r) => cellText(r.twistedWith))).toEqual(['W2, W4', 'W1, W4', '', 'W1, W2'])
  })

  it('names all of them, and a core by its cable', () => {
    const doc = changed((d) => {
      d.wires[1].id = d.wires[2].id = 'w1'
      // The brown core with the id of the black one, as in the list of the cable.
      d.wires[11].id = d.cables[0].coreWireIds[1] = 'w11'
    })
    expect(notDrawn(doc)).toEqual([
      'W1 XL1 – Q1:1: it has the same id as wires W2 XL2 – Q1:3 and W3 XL3 – Q1:5',
      'W2 XL2 – Q1:3: it has the same id as wires W1 XL1 – Q1:1 and W3 XL3 – Q1:5',
      'W3 XL3 – Q1:5: it has the same id as wires W1 XL1 – Q1:1 and W2 XL2 – Q1:3',
      'CBL1 BK U1:U – M1:U: it has the same id as wire CBL1 BN U1:V – M1:V',
      'CBL1 BN U1:V – M1:V: it has the same id as wire CBL1 BK U1:U – M1:U'
    ])
    expect(said(doc, 'same-id')).toHaveLength(2)
    expect(wiringTable(doc)).toEqual(wiringTable(original))
  })
})

describe('other things with one id', () => {
  /** K1 a second time, as somebody would copy it in the file, with its place on a sheet of its own. */
  function copied(edit: (copy: HarnessDocument['connectors'][number]) => void): HarnessDocument {
    return changed((d) => {
      const copy = structuredClone(d.connectors.find((c) => c.designator === 'K1')!)
      copy.designator = 'K2'
      edit(copy)
      d.connectors.push(copy)
      if (copy.id === 'conn-K1') return
      d.circuit!.sheets.push({ id: 'more' })
      ;['coil', 'main', 'aux'].forEach((unit, column) =>
        d.circuit!.placements.push({ ownerId: copy.id, unit, sheetId: 'more', column, row: 0 })
      )
    })
  }
  const onK1 = original.wires.filter((w) => w.ends.some((e) => e.type === 'cavity' && e.cavityId.startsWith('cav-K1-'))).length

  it('is a device copied with its terminals: no wire goes to either', () => {
    const doc = copied((copy) => {
      copy.id = 'conn-K2'
      copy.cavities[1].pin = { partNumber: 'EX-PIN-2' }
    })
    doc.connectors.find((c) => c.designator === 'K1')!.cavities[1].pin = { partNumber: 'EX-PIN-1' }
    const list = notDrawn(doc)
    expect(onK1).toBe(10)
    expect(list).toHaveLength(onK1)
    expect(list).toContain('W21 A1:Q1 – K1:A1 or K2:A1: K1:A1 and K2:A1 have the same id')
    expect(said(doc, 'same-id')).toEqual([
      'error: Some terminals have the same id, so no wire to them is drawn: K1:A1 and K2:A1, K1:A2 and K2:A2, K1:1 and K2:1, ' +
        'K1:2 and K2:2, K1:3 and K2:3, K1:4 and K2:4, K1:5 and K2:5, K1:6 and K2:6, K1:13 and K2:13, K1:14 and K2:14. ' +
        'Each needs an id of its own in the file.'
    ])
    // Both devices have a place, and are there.
    const { sheets } = layoutCircuit(doc, catalog)
    expect(sheets.flatMap((s) => s.units.filter((u) => u.unit.key === 'coil').map((u) => u.unit.designator))).toEqual(['K1', 'K2'])
    // The table does not choose one of them either.
    const row = wiringTable(doc).rows.find((r) => cellText(r.conductor).startsWith('W21.'))!
    expect(cellText(row.to)).toBe('K1.A1 or K2.A1')
    const contacts = wiringTable(doc).rows.map((r) => cellText(r.fromContactPn)).filter(Boolean)
    expect(contacts).toEqual(['EX-PIN-1 or EX-PIN-2'])
  })

  it('is a device copied with its id: neither is drawn, as its place could be of either', () => {
    const doc = copied((copy) => copy.cavities.forEach((c) => (c.id = c.id.replace('K1', 'K2'))))
    const list = notDrawn(doc)
    expect(list).toHaveLength(onK1)
    expect(list).toContain('W21 A1:Q1 – K1:A1: K1 and K2 have the same id')
    expect(said(doc, 'same-id')).toEqual([
      'error: K1 and K2 have the same id (conn-K1), so neither they nor their wires are drawn. Each needs an id of its own in the file.'
    ])
    const { sheets } = layoutCircuit(doc, catalog)
    expect(sheets.flatMap((s) => s.units.filter((u) => /^K/.test(u.unit.designator)))).toEqual([])
    // The error says it all.
    expect(said(doc, 'unknown-unit')).toEqual([])
    expect(said(doc, 'unit-not-placed')).toEqual([])
  })

  it('is one terminal twice in a device', () => {
    const doc = changed((d) => void (d.connectors.find((c) => c.designator === 'K1')!.cavities[1].id = 'cav-K1-A1'))
    expect(notDrawn(doc)).toEqual([
      'W21 A1:Q1 – K1:A1 or K1:A2: K1:A1 and K1:A2 have the same id',
      // Its terminal is gone with the id.
      'W22 ? – XM1: one of its ends is not in the harness'
    ])
  })

  it('is two splices', () => {
    const doc = changed((d) => {
      d.splices.find((s) => s.designator === 'XM1')!.id = 'splice-XPE'
      d.circuit!.rails = d.circuit!.rails.filter((r) => r.name !== '0 V')
      for (const w of d.wires) for (const e of w.ends) if (e.type === 'splice' && e.spliceId === 'splice-XM1') e.spliceId = 'splice-XPE'
    })
    const list = notDrawn(doc)
    expect(list).toHaveLength(6)
    expect(list).toContain('W10 XPE or XM1 – U1:PE: XPE and XM1 have the same id')
    expect(said(doc, 'same-id')).toEqual([
      'error: XPE and XM1 have the same id (splice-XPE), so neither they nor their wires are drawn. Each needs an id of its own in the file.'
    ])
  })

  it('is a splice and a device', () => {
    const doc = changed((d) => {
      d.connectors.find((c) => c.designator === 'H1')!.id = 'splice-XPE'
      d.circuit!.placements = d.circuit!.placements.map((p) => (p.ownerId === 'conn-H1' ? { ...p, ownerId: 'splice-XPE' } : p))
    })
    expect(notDrawn(doc).map((line) => line.split(': ').at(-1))).toEqual(Array(3).fill('H1 and XPE have the same id'))
    expect(said(doc, 'same-id')).toHaveLength(1)
  })

  it('is two cables: a core could be of either', () => {
    const doc = changed((d) => void d.cables.push({ ...structuredClone(d.cables[0]), name: 'CBL2' }))
    const list = notDrawn(doc)
    expect(list).toHaveLength(5)
    expect(list[0]).toBe('CBL1 BK or CBL2 BK U1:U – M1:U: CBL1 and CBL2 have the same id')
    expect(list[4]).toBe('CBL1 drain or CBL2 drain CBL1 or CBL2 shield a – U1:PE2: CBL1 and CBL2 have the same id')
    expect(said(doc, 'same-id')).toHaveLength(1)
  })

  it('comes before anything is placed, and Generate places the rest', () => {
    const { doc } = circuitFixture()
    doc.connectors.push({ ...structuredClone(doc.connectors[1]), designator: 'K2' })
    doc.wires[1].id = 'w1'
    expect(said(doc, 'same-id')).toHaveLength(3)
    const edit = planGenerate(doc, resolveUnits(doc, catalog))
    if ('error' in edit) throw new Error(edit.error)
    edit.apply!(doc)
    expect(doc.circuit!.placements.some((p) => p.ownerId === 'conn-K1')).toBe(false)
    expect(doc.circuit!.placements.some((p) => p.ownerId === 'conn-A1')).toBe(true)
    // Also with a place from before the copy was made.
    const later = copied((copy) => void (copy.designator = 'K2'))
    expect(planGenerate(later, resolveUnits(later, catalog))).not.toHaveProperty('error')
  })

  it('is no matter for a formboard, which takes the first as before', () => {
    const doc = copied((copy) => void (copy.id = 'conn-K2'))
    doc.wires[1].id = 'w1'
    delete doc.drawing.type
    expect(said(doc, 'same-id')).toEqual([])
    const row = wiringTable(doc).rows.find((r) => cellText(r.conductor).startsWith('W21.'))!
    expect(cellText(row.to)).toBe('K1.A1')
    // Both rows are those of the last wire with this id.
    expect(wiringTable(doc).rows.slice(0, 2).map((r) => cellText(r.from))).toEqual(['XL2 (clip)', 'XL2 (clip)'])
  })
})
