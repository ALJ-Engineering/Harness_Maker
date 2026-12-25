import { describe, it, expect } from 'vitest'
import { demoDocument } from '@shared/model/document'
import type { EntityRef, Finding } from '@shared/drc'
import { planBoard } from '@shared/print/board'
import { sheetMm } from '@shared/print/sheet'
import { overlapFindings } from '@shared/print/sheetFindings'
import { documentToFormboard } from '../flow/toFormboard'
import { findingKey, formboardIds, refFlowTarget, resolveJumpTarget, revealSide } from './drcJump'

const doc = demoDocument()

/** The two views, named so the expectations below read as prose. */
const SCHEMATIC = 'schematic' as const
const FORMBOARD = 'formboard' as const

describe('refFlowTarget — which element stands for a DRC ref in one view', () => {
  it('a body is the same node in both views', () => {
    for (const kind of ['connector', 'splice', 'freeTerminal'] as const) {
      const ref: EntityRef = { kind, id: 'body-1' }
      expect(refFlowTarget(doc, ref, SCHEMATIC)).toEqual({ kind: 'node', id: 'body-1' })
      expect(refFlowTarget(doc, ref, FORMBOARD)).toEqual({ kind: 'node', id: 'body-1' })
    }
  })

  // The branch that changed in Task 7: the schematic projection has no branch
  // points at all, so claiming one would send a jump to a pane that cannot show
  // it — and, single-pane, render the finding as clickable-but-dead.
  it('a branch point is a formboard node and nothing in the schematic', () => {
    const ref: EntityRef = { kind: 'branchPoint', id: 'bp-1' }
    expect(refFlowTarget(doc, ref, FORMBOARD)).toEqual({ kind: 'node', id: 'bp-1' })
    expect(refFlowTarget(doc, ref, SCHEMATIC)).toBeNull()
  })

  it('a cavity resolves to its OWNING connector node, in both views', () => {
    const ref: EntityRef = { kind: 'cavity', id: 'cav-x1-2' }
    expect(refFlowTarget(doc, ref, SCHEMATIC)).toEqual({ kind: 'node', id: 'conn-x1' })
    expect(refFlowTarget(doc, ref, FORMBOARD)).toEqual({ kind: 'node', id: 'conn-x1' })
  })

  it('a cavity nothing owns resolves to nothing', () => {
    const ref: EntityRef = { kind: 'cavity', id: 'cav-nope' }
    expect(refFlowTarget(doc, ref, SCHEMATIC)).toBeNull()
    expect(refFlowTarget(doc, ref, FORMBOARD)).toBeNull()
  })

  it('a wire is a schematic edge and nothing on the formboard', () => {
    const ref: EntityRef = { kind: 'wire', id: 'wire-1' }
    expect(refFlowTarget(doc, ref, SCHEMATIC)).toEqual({ kind: 'edge', id: 'wire-1' })
    expect(refFlowTarget(doc, ref, FORMBOARD)).toBeNull()
  })

  it('a segment is a formboard edge and nothing in the schematic', () => {
    const ref: EntityRef = { kind: 'segment', id: 'seg-1' }
    expect(refFlowTarget(doc, ref, FORMBOARD)).toEqual({ kind: 'edge', id: 'seg-1' })
    expect(refFlowTarget(doc, ref, SCHEMATIC)).toBeNull()
  })

  it('a PLC schematic can show none of them: its page is a picture', () => {
    for (const kind of ['connector', 'splice', 'freeTerminal', 'wire', 'segment', 'branchPoint'] as const)
      expect(refFlowTarget(doc, { kind, id: 'x' }, 'circuit'), kind).toBeNull()
    expect(refFlowTarget(doc, { kind: 'cavity', id: 'cav-x1-2' }, 'circuit')).toBeNull()
    expect(refFlowTarget(doc, { kind: 'block', id: 'bom' }, 'circuit')).toBeNull()
    // A canvas beside it still can.
    expect(resolveJumpTarget(doc, { kind: 'wire', id: 'wire-1' }, ['circuit', SCHEMATIC])).toEqual({ kind: 'edge', id: 'wire-1' })
  })

  it('things that are neither node nor edge resolve to nothing in either view', () => {
    for (const kind of ['cable', 'sleeving', 'twist'] as const) {
      const ref: EntityRef = { kind, id: 'x' }
      expect(refFlowTarget(doc, ref, SCHEMATIC)).toBeNull()
      expect(refFlowTarget(doc, ref, FORMBOARD)).toBeNull()
    }
  })
})

describe('resolveJumpTarget — the focused pane first, then the other visible one', () => {
  it('takes the FIRST view that resolves, so a tie goes to the focused pane', () => {
    const ref: EntityRef = { kind: 'cavity', id: 'cav-x2-a' }
    expect(resolveJumpTarget(doc, ref, [SCHEMATIC, FORMBOARD])).toEqual({
      kind: 'node',
      id: 'conn-x2'
    })
    expect(resolveJumpTarget(doc, ref, [FORMBOARD, SCHEMATIC])).toEqual({
      kind: 'node',
      id: 'conn-x2'
    })
  })

  it('falls through to the other visible pane when the focused one cannot show it', () => {
    // Focused pane is the schematic; only the formboard draws branch points.
    expect(resolveJumpTarget(doc, { kind: 'branchPoint', id: 'bp-1' }, [SCHEMATIC, FORMBOARD])).toEqual(
      { kind: 'node', id: 'bp-1' }
    )
    // …and the mirror case: focused formboard, wire only in the schematic.
    expect(resolveJumpTarget(doc, { kind: 'wire', id: 'wire-1' }, [FORMBOARD, SCHEMATIC])).toEqual({
      kind: 'edge',
      id: 'wire-1'
    })
  })

  it('no-ops when the one visible view cannot show it (the single-pane case)', () => {
    expect(resolveJumpTarget(doc, { kind: 'branchPoint', id: 'bp-1' }, [SCHEMATIC])).toBeNull()
    expect(resolveJumpTarget(doc, { kind: 'segment', id: 'seg-1' }, [SCHEMATIC])).toBeNull()
    expect(resolveJumpTarget(doc, { kind: 'wire', id: 'wire-1' }, [FORMBOARD])).toBeNull()
  })

  it('no-ops on an empty view list rather than throwing', () => {
    expect(resolveJumpTarget(doc, { kind: 'wire', id: 'wire-1' }, [])).toBeNull()
  })
})

describe('an overlap finding on the formboard', () => {
  it('lights up both things, by the ids the canvas really gives them', () => {
    // Everything that has a node or edge of its own: a table, the BOM, the
    // tolerance table, a text, a dot and a segment, all piled onto X2.
    const d = demoDocument()
    d.drawing.sheetOrigin = { x: 0, y: 20 }
    d.drawing.toleranceTable = { bands: [{ plus: 5, minus: 5, unit: 'mm' }] }
    const at = { x: 340, y: 50 }
    d.drawing.blocks = { pinout: { 'conn-x1': at }, bom: at, tolerance: at, textOffsets: { 'body:conn-x1': { x: 317, y: 3 } } }
    const findings = overlapFindings(planBoard(d, sheetMm(d.drawing.sheet)).overlaps)
    const flow = documentToFormboard(d)
    const drawn = new Set([...flow.nodes, ...flow.edges].map((e) => e.id))
    const lit = new Set(findings.flatMap((f) => formboardIds(d, f)))
    for (const id of ['tbl:conn-x1', '__bom', '__tolerance', 'txt:body:conn-x1', 'conn-x2', 'seg-1']) expect(lit).toContain(id)
    for (const id of lit) expect(drawn).toContain(id)
    for (const f of findings) expect(formboardIds(d, f)).toHaveLength(2)
  })

  it('has a picture block too, but the title block is part of the sheet, not an element', () => {
    expect(refFlowTarget(doc, { kind: 'block', id: 'picture:conn-x1' }, FORMBOARD)).toEqual({ kind: 'node', id: 'pic:conn-x1' })
    expect(refFlowTarget(doc, { kind: 'block', id: 'titleBlock' }, FORMBOARD)).toBeNull()
  })

  it('names nothing in the schematic, which draws neither blocks nor formboard texts', () => {
    expect(refFlowTarget(doc, { kind: 'block', id: 'bom' }, SCHEMATIC)).toBeNull()
    expect(refFlowTarget(doc, { kind: 'text', id: 'len:seg-1' }, SCHEMATIC)).toBeNull()
  })
})

describe('revealSide — the pane that shows a spot on the formboard', () => {
  it('is the focused pane when it is a formboard, else the other visible one', () => {
    expect(revealSide({ split: true, left: FORMBOARD, right: FORMBOARD }, 'right')).toEqual({ side: 'right', switchView: false })
    expect(revealSide({ split: true, left: SCHEMATIC, right: FORMBOARD }, 'left')).toEqual({ side: 'right', switchView: false })
    expect(revealSide({ split: false, left: FORMBOARD, right: SCHEMATIC }, 'left')).toEqual({ side: 'left', switchView: false })
  })

  it('turns the focused pane into a formboard when none is on screen', () => {
    // The hidden right pane IS a formboard here; it must not be picked.
    expect(revealSide({ split: false, left: SCHEMATIC, right: FORMBOARD }, 'left')).toEqual({ side: 'left', switchView: true })
    expect(revealSide({ split: true, left: SCHEMATIC, right: SCHEMATIC }, 'right')).toEqual({ side: 'right', switchView: true })
  })
})

describe('findingKey', () => {
  const at = { x: 0, y: 0, w: 1, h: 1 }
  const overlap = (message: string): Finding => ({
    ruleId: 'overlap',
    severity: 'warning',
    message,
    refs: [{ kind: 'text', id: 'len:s' }, { kind: 'segment', id: 't' }],
    at
  })

  it('keeps an overlap the same finding while a drag changes the length it quotes', () => {
    expect(findingKey(overlap('Length "300 mm" of A–B overlaps segment C–D'))).toBe(
      findingKey(overlap('Length "310 mm" of A–B overlaps segment C–D'))
    )
  })

  it('tells findings without refs apart by their message', () => {
    const note = (message: string): Finding => ({ ruleId: 'repaired-on-load', severity: 'info', message, refs: [] })
    expect(findingKey(note('a'))).not.toBe(findingKey(note('b')))
  })
})
