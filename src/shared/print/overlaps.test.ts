import { describe, it, expect } from 'vitest'
import { demoDocument, emptyDocument } from '@shared/model/document'
import { computeFormboard, textKey } from '@shared/model/formboard'
import type { HarnessDocument, Vec2 } from '@shared/model/schema'
import { planBoard, type PartImages } from './board'
import { sheetMm } from './sheet'

/**
 * Every case goes through `planBoard`, the one place the app, the PDF export and
 * the CLI get their overlaps from. The fixtures pin the sheet at 0,0 and every
 * block out of the way, so an expected pair is the only thing on top of
 * anything.
 */
const pairs = (doc: HarnessDocument, images: PartImages = {}): string[] =>
  planBoard(doc, sheetMm(doc.drawing.sheet), undefined, images).overlaps.map((o) => `${o.a.name} / ${o.b.name}`)

/**
 * An A1 sheet (841 × 594) with bodies joined by the given limbs. Terminals carry
 * no pinout table worth the name, so blocks stay few: the BOM is parked in the
 * top-right corner.
 */
function board(
  bodies: Record<string, Vec2>,
  limbs: [string, string][] = [],
  over: (doc: HarnessDocument) => void = () => {}
): HarnessDocument {
  const doc = emptyDocument()
  doc.drawing.sheet = { paper: 'A1', orientation: 'landscape' }
  doc.drawing.sheetOrigin = { x: 0, y: 0 }
  doc.drawing.blocks = { bom: { x: 640, y: 5 } }
  for (const [name, pos] of Object.entries(bodies)) {
    doc.splices.push({ id: name, designator: name, kind: 'butt' })
    doc.placements.push({ refId: name, pos })
  }
  limbs.forEach(([a, b], i) => {
    const id = `${a}-${b}`
    doc.segments.push({ id, from: { type: 'body', refId: a }, to: { type: 'body', refId: b } })
    doc.wires.push({
      id: `w${i}`,
      ends: [
        { type: 'splice', spliceId: a },
        { type: 'splice', spliceId: b }
      ],
      gauge: { value: 1, unit: 'mm2' },
      color: { base: 'RD' }
    })
    doc.wireRoutes.push({ wireId: `w${i}`, path: [id] })
  })
  over(doc)
  return doc
}

const photo: PartImages = { 'PN-1': { href: 'x', pxW: 100, pxH: 100 } }

describe('planBoard overlaps', () => {
  it('reports nothing on a board where nothing lies on anything', () => {
    expect(pairs(demoDocument())).toEqual([])
    expect(pairs(board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B']]))).toEqual([])
  })

  describe('blocks', () => {
    it('names the pinout table and the body it covers', () => {
      const doc = demoDocument()
      doc.drawing.sheetOrigin = { x: 0, y: 20 }
      doc.drawing.blocks = { pinout: { 'conn-x1': { x: 340, y: 50 } } }
      const [o] = planBoard(doc, sheetMm(doc.drawing.sheet)).overlaps
      expect(o.a).toEqual({ ref: { kind: 'block', id: 'pinout:conn-x1' }, name: 'pinout table for X1' })
      expect(o.b).toEqual({ ref: { kind: 'connector', id: 'conn-x2' }, name: 'X2' })
      expect(pairs(doc)).toContain('pinout table for X1 / segment X1–X2')
    })

    it('reports a part picture on a wire', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B']], (d) => {
        d.splices[0].part = { partNumber: 'PN-1' }
        d.drawing.blocks!.picture = { A: { x: 150, y: 90 } }
      })
      expect(pairs(doc, photo)).toEqual(['picture of A / segment A–B'])
    })

    it('reports the BOM block, which carries no position of its own but still hides what is under it', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B']], (d) => {
        d.drawing.blocks!.bom = { x: 150, y: 95 }
      })
      expect(pairs(doc)).toEqual(['BOM block / segment A–B'])
    })

    it('reports the tolerance table on the BOM block', () => {
      const doc = board({ A: { x: 100, y: 300 } }, [], (d) => {
        d.drawing.toleranceTable = { bands: [{ plus: 5, minus: 5, unit: 'mm' }] }
        d.drawing.blocks!.tolerance = { x: 645, y: 8 }
      })
      expect(pairs(doc)).toEqual(['BOM block / length tolerance table'])
    })

    it('names the title block second, whatever it covers', () => {
      // Printable A1 landscape is 825 × 565; the title block is its bottom-right corner.
      const doc = board({ A: { x: 700, y: 550 } })
      expect(pairs(doc)).toEqual(['A / title block'])
    })

    it('counts a wire and its own length text once, and the text alone when only it is covered', () => {
      const line = { A: { x: 100, y: 200 }, B: { x: 400, y: 200 } }
      const onWire = board(line, [['A', 'B']], (d) => {
        d.splices[0].part = { partNumber: 'PN-1' }
        d.drawing.blocks!.picture = { A: { x: 235, y: 185 } }
      })
      expect(pairs(onWire, photo)).toEqual(['picture of A / segment A–B'])
      const h = planBoard(onWire, sheetMm(onWire.drawing.sheet), undefined, photo).pictures[0].rect.h
      // Bottom edge 2 mm above the wire: over the text (which starts 1 mm above it), clear of the line.
      onWire.drawing.blocks!.picture = { A: { x: 235, y: 198 - h } }
      expect(pairs(onWire, photo)).toEqual(['picture of A / length "300 mm" of A–B'])
    })

    it('counts a body and its own designator once', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [], (d) => {
        d.splices[0].part = { partNumber: 'PN-1' }
        d.drawing.blocks!.picture = { A: { x: 395, y: 80 } }
      })
      expect(pairs(doc, photo)).toEqual(['picture of A / B'])
    })

    it('does not report blocks that only touch', () => {
      const doc = board({ A: { x: 100, y: 300 }, B: { x: 300, y: 300 } }, [], (d) => {
        for (const s of d.splices) s.part = { partNumber: 'PN-1' }
        d.drawing.blocks!.picture = { A: { x: 100, y: 100 }, B: { x: 130, y: 100 } }
      })
      expect(pairs(doc, photo)).toEqual([])
    })
  })

  describe('texts', () => {
    it('reports a designator with a wire through it, its own body’s wire included', () => {
      // Up and to the right of A is where its designator sits.
      const doc = board({ A: { x: 100, y: 200 }, B: { x: 200, y: 140 } }, [['A', 'B']])
      expect(pairs(doc)).toEqual(['designator "A" / segment A–B'])
    })

    it('has nothing to report on a bundle’s own texts where the app puts them, two twisted pairs in it included', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B'], ['A', 'B'], ['A', 'B'], ['A', 'B']], (d) => {
        // Four wires on ONE limb: `board` makes a segment per pair, so keep the first.
        d.segments = [d.segments[0]]
        d.twists = [['w0', 'w1'], ['w2', 'w3']].map((wireIds, i) => ({
          id: `t${i}`, wireIds, layLengthMm: 25, span: { segmentIds: ['A-B'] }
        }))
      })
      const texts = computeFormboard(doc).texts.map((t) => t.key)
      expect(texts).toEqual(expect.arrayContaining([textKey.bundleLength('A-B'), textKey.twist('t0'), textKey.twist('t1')]))
      expect(pairs(doc)).toEqual([])
    })

    it('never reports a length text against its own wire, even where the wire runs through it', () => {
      expect(pairs(board({ A: { x: 100, y: 100 }, B: { x: 100, y: 400 } }, [['A', 'B']]))).toEqual([])
    })

    it('reports a length text the user moved onto another wire', () => {
      const doc = board(
        { A: { x: 100, y: 100 }, B: { x: 400, y: 100 }, C: { x: 100, y: 200 }, D: { x: 400, y: 200 } },
        [['A', 'B'], ['C', 'D']],
        (d) => (d.drawing.blocks!.textOffsets = { [textKey.length('A-B')]: { x: 60, y: 102 } })
      )
      expect(pairs(doc)).toEqual(['length "300 mm" of A–B / segment C–D'])
    })

    it('reports two texts printed over each other', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [], (d) => {
        d.drawing.blocks!.textOffsets = { [textKey.body('A')]: { x: 300, y: 0 } }
      })
      expect(pairs(doc)).toEqual(['designator "A" / designator "B"'])
    })

    it('reports a text on a connection point that is not its own', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [], (d) => {
        d.drawing.blocks!.textOffsets = { [textKey.body('A')]: { x: 296, y: 5 } }
      })
      expect(pairs(doc)).toEqual(['designator "A" / B'])
    })

    it('reports a free label on a wire it does not point at', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B']], (d) => {
        d.branchPoints.push({ id: 'bp', pos: { x: 200, y: 300 } })
        d.labels.push({ id: 'l', target: { type: 'branchPoint', branchId: 'bp' }, kind: 'flag', text: 'PUMP', pos: { x: 150, y: 101 } })
      })
      expect(pairs(doc)).toEqual(['label "PUMP" / segment A–B'])
    })

    it('counts a sleeve band as part of its wire, only where the sleeve is', () => {
      // The label's glyphs end 1 mm above the wire: clear of the 1 mm line, not of the 4 mm sleeve.
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B']], (d) => {
        d.branchPoints.push({ id: 'bp', pos: { x: 200, y: 300 } })
        d.labels.push({ id: 'l', target: { type: 'branchPoint', branchId: 'bp' }, kind: 'flag', text: 'PUMP', pos: { x: 110, y: 99 } })
      })
      expect(pairs(doc)).toEqual([])
      const sleeve = (startFraction: number): void => {
        doc.sleeving = [
          {
            id: 's',
            sleevingType: 'pvc',
            target: { type: 'wire', wireId: 'w0' },
            span: { segmentIds: ['A-B'], startFraction, endFraction: 1 }
          }
        ]
      }
      sleeve(0)
      expect(pairs(doc)).toEqual(['label "PUMP" / segment A–B'])
      sleeve(0.5)
      expect(pairs(doc)).toEqual([])
    })
  })

  describe('connection points and wires', () => {
    it('reports a wire running over a connection point it does not end on', () => {
      const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 }, C: { x: 250, y: 100.5 } }, [['A', 'B']], (d) => {
        d.drawing.blocks!.textOffsets = { [textKey.body('C')]: { x: 0, y: -20 } }
      })
      expect(pairs(doc)).toEqual(['C / segment A–B'])
    })

    it('reports two connection points in the same place', () => {
      const doc = board({ A: { x: 100, y: 100 } }, [], (d) => d.branchPoints.push({ id: 'bp', pos: { x: 101, y: 100 } }))
      expect(pairs(doc)).toEqual(['A / branch point'])
    })

    it('reports a wire lying along another, but not wires that cross or fan out from one point', () => {
      const along = board(
        { A: { x: 100, y: 100 }, B: { x: 400, y: 100 }, C: { x: 200, y: 120 }, D: { x: 500, y: 120 } },
        [['A', 'B'], ['C', 'D']]
      )
      expect(pairs(along)).toEqual([])
      const hide = (doc: HarnessDocument): string[] => pairs(doc).filter((p) => p.startsWith('segment'))
      for (const id of ['C', 'D']) along.placements.find((p) => p.refId === id)!.pos.y = 100.4
      expect(hide(along)).toEqual(['segment A–B / segment C–D'])

      const cross = board(
        { A: { x: 100, y: 100 }, B: { x: 400, y: 100 }, C: { x: 170, y: 60 }, D: { x: 230, y: 160 } },
        [['A', 'B'], ['C', 'D']]
      )
      expect(hide(cross)).toEqual([])
      const fan = board(
        { A: { x: 100, y: 200 }, B: { x: 400, y: 200 }, C: { x: 400, y: 240 } },
        [['A', 'B'], ['A', 'C']]
      )
      expect(hide(fan)).toEqual([])
    })
  })

  it('leaves out what does not print: an overlap entirely off the sheet', () => {
    const doc = board({ A: { x: 1500, y: 100 } }, [], (d) => d.branchPoints.push({ id: 'bp', pos: { x: 1500, y: 100 } }))
    expect(pairs(doc)).toEqual([])
  })

  it('says where the overlap is, in model mm', () => {
    const doc = board({ A: { x: 100, y: 100 }, B: { x: 400, y: 100 } }, [['A', 'B']], (d) => {
      d.splices[0].part = { partNumber: 'PN-1' }
      d.drawing.blocks!.picture = { A: { x: 150, y: 90 } }
    })
    const [o] = planBoard(doc, sheetMm(doc.drawing.sheet), undefined, photo).overlaps
    expect(o.at).toEqual({ x: 150, y: 99.5, w: 30, h: 1 })
  })
})
