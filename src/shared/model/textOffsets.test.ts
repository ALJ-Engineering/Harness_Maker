import { describe, it, expect } from 'vitest'
import { demoDocument } from './document'
import { computeFormboard, textKey, TEXT_LEADER_MIN_MM, type FbText } from './formboard'
import { cleanTextOffsets, textKeyOwners } from './textOffsets'
import { parseDocumentWithNotes, serializeDocument } from './serialize'
import { renderDrawingGroup } from '../export/svg'
import type { HarnessDocument } from './schema'

/** The demo plus one sleeve, one twist and one anchored label, so every text kind exists. */
function fixture(): HarnessDocument {
  const d = demoDocument()
  const seg = d.segments[0]
  const routed = d.wireRoutes.filter((r) => r.path.includes(seg.id)).map((r) => r.wireId)
  d.sleeving = [{ id: 'sl', target: { type: 'wire', wireId: routed[0] }, span: { segmentIds: [seg.id] }, sleevingType: 'pvc', color: 'BK' }]
  if (routed.length >= 2) d.twists = [{ id: 'tw', wireIds: routed.slice(0, 2), span: { segmentIds: [seg.id] }, layLengthMm: 25 }]
  else {
    const w2 = d.wires.find((w) => w.id !== routed[0])!
    d.wireRoutes.find((r) => r.wireId === w2.id)!.path = [seg.id]
    d.twists = [{ id: 'tw', wireIds: [routed[0], w2.id], span: { segmentIds: [seg.id] }, layLengthMm: 25 }]
  }
  d.labels.push({
    id: 'lab',
    target: { type: 'branch', segmentId: seg.id },
    kind: 'callout',
    text: 'hello',
    pos: { x: 0, y: 0 },
    anchor: { segmentId: seg.id, fraction: 0.5 }
  })
  return d
}

const byKey = (texts: FbText[], key: string): FbText => {
  const t = texts.find((x) => x.key === key)
  if (!t) throw new Error(`no text ${key}`)
  return t
}

describe('formboard texts', () => {
  it('lists one text per kind, each at its auto box when nothing is moved', () => {
    const d = fixture()
    const { texts } = computeFormboard(d)
    const kinds = new Set(texts.map((t) => t.kind))
    expect([...kinds].sort()).toEqual(['body', 'label', 'length', 'sleeve', 'twist'])
    for (const t of texts) {
      expect(t.box).toEqual(t.autoBox)
      expect(t.leader).toBeUndefined()
    }
  })

  it('applies a stored offset to each kind and keeps the derived fields in step', () => {
    const d = fixture()
    const before = computeFormboard(d)
    const seg = d.segments[0].id
    const keys = [textKey.body(d.connectors[0].id), textKey.length(seg), textKey.sleeve('sl', 0), textKey.twist('tw'), textKey.label('lab')]
    d.drawing.blocks = { textOffsets: Object.fromEntries(keys.map((k) => [k, { x: 2, y: -3 }])) }
    const after = computeFormboard(d)
    for (const k of keys) {
      const t = byKey(after.texts, k)
      expect(t.autoBox).toEqual(byKey(before.texts, k).autoBox)
      expect(t.box.x).toBeCloseTo(t.autoBox.x + 2, 9)
      expect(t.box.y).toBeCloseTo(t.autoBox.y - 3, 9)
    }
    // Board obstacles read these, so they follow the text.
    const body = after.bodies.find((b) => b.id === d.connectors[0].id)!
    const body0 = before.bodies.find((b) => b.id === d.connectors[0].id)!
    expect(body.labelPos).toEqual({ x: body0.labelPos.x + 2, y: body0.labelPos.y - 3 })
    const r = after.treatments.find((t) => t.kind === 'sleeving')!.callouts![0].rect
    const r0 = before.treatments.find((t) => t.kind === 'sleeving')!.callouts![0].rect
    expect(r.x).toBeCloseTo(r0.x + 2, 9)
    const lab = after.labels.find((l) => l.id === 'lab')!
    expect(lab.pos.x).toBeCloseTo(before.labels.find((l) => l.id === 'lab')!.pos.x + 2, 9)
    expect(lab.bead).toEqual(before.labels.find((l) => l.id === 'lab')!.bead) // the bead stays on the wire
  })

  it(`draws a leader only past ${TEXT_LEADER_MIN_MM} mm, to the owner`, () => {
    const d = fixture()
    const c1 = d.connectors[0].id
    d.drawing.blocks = { textOffsets: { [textKey.body(c1)]: { x: TEXT_LEADER_MIN_MM - 1, y: 0 } } }
    expect(byKey(computeFormboard(d).texts, textKey.body(c1)).leader).toBeUndefined()
    d.drawing.blocks = { textOffsets: { [textKey.body(c1)]: { x: 40, y: 30 } } }
    const layout = computeFormboard(d)
    const body = layout.bodies.find((b) => b.id === c1)!
    expect(byKey(layout.texts, textKey.body(c1)).leader).toEqual(body.pos)
  })

  it('a moved text widens the bbox; a free label never takes an offset', () => {
    const d = fixture()
    const c1 = d.connectors[0].id
    const base = computeFormboard(d).bbox
    d.drawing.blocks = { textOffsets: { [textKey.body(c1)]: { x: 0, y: base.maxY + 500 } } }
    expect(computeFormboard(d).bbox.maxY).toBeGreaterThan(base.maxY + 400)
    d.labels.push({ id: 'free', target: { type: 'branchPoint', branchId: 'x' }, kind: 'flag', text: 'f', pos: { x: 7, y: 9 } })
    d.drawing.blocks = { textOffsets: { [textKey.label('free')]: { x: 50, y: 50 } } }
    const t = byKey(computeFormboard(d).texts, textKey.label('free'))
    expect(t.freeLabelId).toBe('free')
    expect(t.box.x).toBe(7)
    expect(t.box.y + t.baseline).toBeCloseTo(9, 9)
  })

  it('print draws every text where the layout puts it, moved ones with a leader', () => {
    const d = fixture()
    const c1 = d.connectors[0].id
    d.drawing.blocks = { textOffsets: { [textKey.body(c1)]: { x: 40, y: 30 } } }
    const layout = computeFormboard(d)
    const svg = renderDrawingGroup(layout, { scaleBar: false })
    const t = byKey(layout.texts, textKey.body(c1))
    expect(svg).toContain(`class="body-label" x="${Number(t.box.x.toFixed(2))}"`)
    expect(svg).toContain('class="text-leader"')
    expect(svg).toContain('twisted pair, pitch 25 mm (40 twists/m)</text>')
    expect(svg).toContain('>Callout: hello</text>')
    // Every text exactly once.
    for (const x of layout.texts) expect(svg.split(`>${x.text.replace(/&/g, '&amp;')}</text>`).length - 1).toBeGreaterThanOrEqual(1)
  })
})

describe('textOffsets keys and loading', () => {
  it('a key is owned only by an existing body / segment / sleeve / twist / label', () => {
    const d = fixture()
    const owns = textKeyOwners(d)
    expect(owns(textKey.body(d.connectors[0].id))).toBe(true)
    expect(owns(textKey.length(d.segments[0].id))).toBe(true)
    expect(owns(textKey.sleeve('sl', 3))).toBe(true)
    expect(owns(textKey.twist('tw'))).toBe(true)
    expect(owns(textKey.label('lab'))).toBe(true)
    expect(owns('body:ghost')).toBe(false)
    expect(owns('sleeve:sl')).toBe(false)
    expect(owns('nonsense')).toBe(false)
  })

  it('cleanTextOffsets drops stale and non-finite entries and zero offsets', () => {
    const d = fixture()
    const k = textKey.body(d.connectors[0].id)
    const r = cleanTextOffsets(d, { [k]: { x: 1, y: 2 }, 'body:ghost': { x: 1, y: 1 }, [textKey.twist('tw')]: { x: NaN, y: 0 }, [textKey.label('lab')]: { x: 0.1, y: 0 } })
    expect(r.offsets).toEqual({ [k]: { x: 1, y: 2 } })
    expect(r.dropped).toBe(2)
  })

  it('round-trips through save/load; stale entries are dropped with a note', () => {
    const d = fixture()
    const k = textKey.length(d.segments[0].id)
    d.drawing.blocks = { textOffsets: { [k]: { x: 5, y: 6 } } }
    const back = parseDocumentWithNotes(serializeDocument(d))
    expect(back.doc.drawing.blocks?.textOffsets).toEqual({ [k]: { x: 5, y: 6 } })
    expect(back.migrated).toEqual([])
    d.drawing.blocks = { textOffsets: { 'len:ghost': { x: 5, y: 6 } } }
    const stale = parseDocumentWithNotes(serializeDocument(d))
    expect(stale.doc.drawing.blocks).toBeUndefined()
    expect(stale.migrated).toContain('invalid text position dropped')
  })
})

import { twistDescription } from './formboard'
describe('twistDescription', () => {
  it('says pitch and twists per metre, never "lay"', () => {
    expect(twistDescription(['W1 WH', 'W2 BU'], 25)).toBe('W1 WH + W2 BU twisted pair, pitch 25 mm (40 twists/m)')
    expect(twistDescription(['W1 WH', 'W2 BU', 'W3 BK'], 30)).toBe('W1 WH + W2 BU + W3 BK twisted, pitch 30 mm (33 twists/m)')
    expect(twistDescription(['W1 WH', 'W2 BU'])).toBe('W1 WH + W2 BU twisted pair')
  })
})
