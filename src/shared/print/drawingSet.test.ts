import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { circuitFixture, generatedFixture } from '../circuit/fixture'
import { circuitEmptyReason, layoutCircuit } from '../circuit/layout'
import { buildCircuitPages, circuitPageCount } from '../circuit/pages'
import { buildDrawingSet, circuitSetPageCount, missingSymbolsLine, pictureInfoLine, warningsCentre } from './drawingSet'
import { pageSetToHtml } from './html'
import { demoDocument } from '../model/document'
import type { DrawingType, HarnessDocument } from '../model/schema'
import type { LibraryCatalog } from '../parts/catalog'
import { planBoard } from './board'
import { sheetMm } from './sheet'

describe('buildDrawingSet', () => {
  const out = buildDrawingSet(demoDocument(), sheetMm({ paper: 'A3', orientation: 'landscape' }), {})

  it('part 0 = the one drawing page at the drawing sheet, part 1 = documents at A4 landscape', () => {
    expect(out.parts.length).toBe(2)
    expect(out.parts[0].sheet).toEqual({ wMm: 420, hMm: 297 })
    expect(out.parts[1].sheet).toEqual({ wMm: 297, hMm: 210 })
    for (const p of out.parts[0].pages) expect(p.section).toBe('Drawing')
    expect([...new Set(out.parts[1].pages.map((p) => p.section))]).toEqual([
      'Bill of Materials',
      'Wiring Table',
      'Cutlist'
    ])
  })

  it('Page N of M runs across both parts', () => {
    const all = out.parts.flatMap((p) => p.pages)
    expect(all.length).toBe(out.pageCount)
    all.forEach((p, i) => expect(p.svg).toContain(`Page ${i + 1} of ${out.pageCount}`))
  })

  it('exactly one Drawing page on every paper, at the sheet size, with no registration marks', () => {
    const d = demoDocument()
    // Spread the harness so that the old tiler would have needed several A4 tiles.
    d.placements = d.placements.map((p) => ({ ...p, pos: { x: p.pos.x * 3, y: p.pos.y * 2 } }))
    for (const cfg of [
      { paper: 'A4', orientation: 'landscape' },
      { paper: 'A3', orientation: 'portrait' },
      { paper: 'A0', orientation: 'landscape' },
      { paper: 'Plotter', orientation: 'landscape', lengthMm: 3000 },
      { paper: 'Plotter297', orientation: 'landscape', lengthMm: 3000 }
    ] as const) {
      const sheet = sheetMm(cfg)
      const s = buildDrawingSet(d, sheet, {})
      const drawing = s.parts.flatMap((p) => p.pages).filter((p) => p.section === 'Drawing')
      expect(drawing.length).toBe(1)
      expect(s.parts[0].pages).toEqual(drawing)
      expect(drawing[0].svg).toContain(
        `width="${sheet.wMm}mm" height="${sheet.hMm}mm" viewBox="0 0 ${sheet.wMm} ${sheet.hMm}"`
      )
      expect(drawing[0].svg).not.toContain('r="1.5"')
      expect('tileCount' in s).toBe(false)
    }
  })

  it('the drawing page carries no scale note', () => {
    for (const p of out.parts[0].pages) expect(p.svg).not.toContain('not a build template')
  })

  it('pageCount = 1 drawing page + the A4 document pages', () => {
    expect(out.pageCount).toBe(1 + out.parts[1].pages.length)
    expect(out.pageCount).toBe(out.parts.reduce((n, p) => n + p.pages.length, 0))
  })

  it('the drawing page is the drawing sheet, every document page is A4 landscape', () => {
    for (const p of out.parts[0].pages) expect(p.svg).toContain('width="420mm" height="297mm" viewBox="0 0 420 297"')
    for (const p of out.parts[1].pages) expect(p.svg).toContain('width="297mm" height="210mm" viewBox="0 0 297 210"')
  })

  it('a 60-wire harness spills the wiring table onto ≥2 pages, numbered i of k', () => {
    const d = demoDocument()
    const c = d.connectors[0]
    for (let i = 0; i < 60; i++) {
      c.cavities.push({ id: `cav${i}`, position: `${100 + i}`, status: 'populated' })
      d.wires.push({ id: `wx${i}`, ends: [{ type: 'cavity', cavityId: `cav${i}` }, { type: 'freeTerminal', terminalId: d.freeTerminals[0].id }], gauge: { value: 1, unit: 'mm2' }, color: { base: 'BK' } })
    }
    const s = buildDrawingSet(d, sheetMm({ paper: 'A3', orientation: 'landscape' }), {})
    const wiring = s.parts[1].pages.filter((p) => p.section === 'Wiring Table')
    expect(wiring.length).toBeGreaterThanOrEqual(2)
    expect(wiring[0].svg).toContain(`Wiring Table 1 of ${wiring.length}`)
    expect(wiring[wiring.length - 1].svg).toContain(`Wiring Table ${wiring.length} of ${wiring.length}`)
  })

  it('the document pages are always A4, so the wide tables are scaled to the A4 content width', () => {
    const s = buildDrawingSet(demoDocument(), sheetMm({ paper: 'A1', orientation: 'landscape' }), {})
    const wiring = s.parts[1].pages.find((p) => p.section === 'Wiring Table')!.svg
    const xs = [...wiring.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)].map((m) => Number(m[1]) + Number(m[2]))
    expect(Math.max(...xs)).toBeLessThanOrEqual(297)
  })
})

describe('part pictures in the set', () => {
  it('with no images every drawn body is reported as without a picture and no page carries one', () => {
    const d = demoDocument()
    const s = buildDrawingSet(d, sheetMm({ paper: 'A3', orientation: 'landscape' }), {})
    expect(s.bodiesWithoutPicture.length).toBeGreaterThan(0)
    for (const p of s.parts[0].pages) expect(p.svg).not.toContain('data-block="picture:')
  })

  it('an image for a housing puts that picture on the drawing page and off the without list', () => {
    const d = demoDocument()
    const id = d.connectors[0].id
    d.connectors[0].housing = { partNumber: 'HSG-A' }
    const s = buildDrawingSet(d, sheetMm({ paper: 'A3', orientation: 'landscape' }), {}, {
      'HSG-A': { href: 'data:image/png;base64,AAAA', pxW: 400, pxH: 300 }
    })
    expect(s.bodiesWithoutPicture).not.toContain(id)
    expect(s.parts[0].pages.some((p) => p.svg.includes(`data-block="picture:${id}"`))).toBe(true)
  })
})

describe('buildDrawingSet for a PLC schematic', () => {
  const A4 = sheetMm({ paper: 'A4', orientation: 'landscape' })
  const build = (doc: HarnessDocument, catalog?: LibraryCatalog) => buildDrawingSet(doc, A4, {}, {}, catalog)

  it('part 0 = the A3 sheets, part 1 = the A4 documents, numbered on', () => {
    const { doc, catalog } = generatedFixture()
    const set = build(doc, catalog)
    const [sheets, documents] = set.parts
    expect(set.parts).toHaveLength(2)
    expect(sheets.sheet).toEqual({ wMm: 420, hMm: 297 })
    expect(sheets.pages.map((p) => p.section)).toEqual(Array(4).fill('PLC schematic'))
    for (const p of sheets.pages) expect(p.svg).toContain('width="420mm" height="297mm" viewBox="0 0 420 297"')
    expect(documents.sheet).toEqual({ wMm: 297, hMm: 210 })
    expect([...new Set(documents.pages.map((p) => p.section))]).toEqual(['Bill of Materials', 'Wiring Table', 'Cutlist'])

    expect(set.pageCount).toBe(4 + documents.pages.length)
    sheets.pages.forEach((p, i) => expect(p.svg).toContain(`>sheet ${i + 1} of ${set.pageCount}<`))
    documents.pages.forEach((p, i) => expect(p.svg).toContain(`Page ${i + 5} of ${set.pageCount}`))
  })

  it('has nothing to say about a finished schematic', () => {
    const { doc, catalog } = generatedFixture()
    expect(build(doc, catalog)).toMatchObject({
      type: 'circuit',
      drawingPages: 4,
      warnings: [],
      overlaps: [],
      bodiesWithoutPicture: [],
      notDrawn: [],
      missingSymbols: [],
      empty: null
    })
  })

  it('draws with the symbols of the catalog, and hands out the layout it drew', () => {
    const { doc, catalog } = generatedFixture()
    const set = build(doc, catalog)
    const layout = layoutCircuit(doc, catalog)
    expect(set.parts[0].pages).toEqual(buildCircuitPages(doc, layout, {}, set.pageCount))
    expect(set.circuit!.sheets).toEqual(layout.sheets)
    expect(build(doc).parts[0].pages).not.toEqual(set.parts[0].pages)
  })

  it('draws a layout that was already computed, and does not compute another', () => {
    const { doc, catalog } = generatedFixture()
    const layout = layoutCircuit(doc, catalog)
    const set = buildDrawingSet({ doc, layout }, A4, {})
    expect(set.circuit).toBe(layout)
    expect(set.parts).toEqual(build(doc, catalog).parts)
    // Only as a pair, so that it cannot be that of another document.
    // @ts-expect-error there is no argument for a layout alone
    expect(buildDrawingSet(doc, A4, {}, {}, catalog, layout).circuit).not.toBe(layout)
  })

  it('takes a file that has a field called layout for the document it is', () => {
    const sheet = sheetMm({ paper: 'A3', orientation: 'landscape' })
    for (const doc of [demoDocument(), generatedFixture().doc]) {
      const withField = { ...doc, layout: {} } as HarnessDocument
      expect(buildDrawingSet(withField, sheet, {}).pageCount).toBe(buildDrawingSet(doc, sheet, {}).pageCount)
    }
  })

  it('has as many pages as counted beforehand', () => {
    const { doc, catalog } = generatedFixture()
    expect(circuitSetPageCount(doc, layoutCircuit(doc, catalog), {})).toBe(build(doc, catalog).pageCount)
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
    expect(circuitSetPageCount(doc, layoutCircuit(doc, catalog), {})).toBe(build(doc, catalog).pageCount)
  })

  it('ignores the sheet of the formboard and the part pictures', () => {
    const { doc, catalog } = generatedFixture()
    doc.drawing.sheet = { paper: 'Plotter297', orientation: 'landscape', lengthMm: 1000 }
    const images = { 'EX-LAMP': { href: 'data:image/png;base64,AAAA', pxW: 4, pxH: 3 } }
    const { circuit: _, ...set } = buildDrawingSet(doc, sheetMm(doc.drawing.sheet), {}, images, catalog)
    expect(build(doc, catalog)).toMatchObject(set)
  })

  it('names the wires that are not drawn with the reason, and prints them on a page of their own', () => {
    const { doc, catalog } = generatedFixture()
    doc.circuit!.placements = doc.circuit!.placements.filter((p) => p.unit !== 'coil')
    const set = build(doc, catalog)
    expect(set.notDrawn).toEqual([
      'W21 A1:Q1 – K1:A1 (K1.coil has no place on a sheet)',
      'W22 K1:A2 – XM1 (K1.coil has no place on a sheet)'
    ])
    expect(set.drawingPages).toBe(5)
    expect(set.parts[0].pages.map((p) => p.section)).toEqual([...Array<string>(4).fill('PLC schematic'), 'Not drawn'])
    expect(set.parts[1].pages[0].svg).toContain(`Page 6 of ${set.pageCount}`)
    // The other findings are its warnings; those about the wires would say the same again.
    expect(set.warnings).toEqual(['K1.coil has wires, but no place on a sheet'])
  })

  it('names each part without a record once, and warns of what its boxes run into', () => {
    const { doc, catalog } = generatedFixture()
    doc.connectors.push({ ...structuredClone(doc.connectors[7]), id: 'conn-H2', designator: 'H2', cavities: [] })
    const set = build(doc)
    expect(set.missingSymbols).toEqual([
      'EX-BREAKER',
      'EX-CONTACTOR',
      'EX-INVERTER',
      'EX-MOTOR',
      'EX-PLC',
      'EX-BUTTON',
      'EX-SENSOR',
      'EX-LAMP'
    ])
    expect(set.warnings).toContain('Sheet 1: A1.device and Q1.device overlap.')
    expect(set.warnings.filter((w) => w.includes('is not drawn'))).toEqual([])
    expect(set.notDrawn.length).toBeGreaterThan(0)
    expect(build(doc, catalog).missingSymbols).toEqual([])
  })

  it('has no page to draw before there is a layout, and says why', () => {
    const { doc, catalog } = circuitFixture()
    const set = build(doc, catalog)
    expect(set.empty).toBe(circuitEmptyReason(doc))
    expect(set.empty).toContain('Press Generate')
    expect(set.parts[0].pages).toEqual([])
    expect(set.drawingPages).toBe(0)
    expect(set.pageCount).toBe(set.parts[1].pages.length)
    expect(set.parts[1].pages[0].svg).toContain(`Page 1 of ${set.pageCount}`)
  })

  it('draws the same file as a formboard, whether it has a schematic or not', () => {
    const { doc, catalog } = generatedFixture()
    const html = (type: DrawingType | undefined, circuit: boolean): string[] => {
      const d = structuredClone(doc)
      if (type) d.drawing.type = type
      else delete d.drawing.type
      if (!circuit) delete d.circuit
      const set = build(d, catalog)
      expect(set).toMatchObject({ type: 'formboard', drawingPages: 1, notDrawn: [], missingSymbols: [], empty: null })
      expect(set.parts[0].pages.map((p) => p.section)).toEqual(['Drawing'])
      expect(set.parts[0].sheet).toEqual(A4)
      expect(set.parts[1].pages[0].svg).toContain(`Page 2 of ${set.pageCount}`)
      expect('circuit' in set).toBe(false)
      return set.parts.map((p) => pageSetToHtml(p, 'T'))
    }
    const plain = html(undefined, false)
    expect(html(undefined, true)).toEqual(plain)
    expect(html('formboard', true)).toEqual(plain)
  })
})

/**
 * THE PRINT PATH MUST NOT CONTAIN A CSS THEME TOKEN.
 *
 * The renderer is themed with a custom-property layer (`index.css`:
 * `--ink`, `--panel-bg`, …). The printed sheet is white paper and the PDF is a
 * manufacturing drawing, so `src/shared/print/`, `src/shared/export/` and
 * `src/shared/circuit/` are deliberately outside that layer and must emit
 * literal colours only.
 *
 * This is a guard, not a style preference, because a leak is SILENT. The hidden
 * print window (`src/main/pdf.ts`) defines no custom properties at all, so an
 * undefined `var()` resolves to the CSS **initial** value of whatever property
 * it sits on. Both halves were measured on the real export:
 *
 *   fill="var(--ink)"    → initial is `black`  → the mark survives in the wrong
 *                          colour (grey title-block labels printed black)
 *   stroke="var(--ink)"  → initial is `none`   → THE MARK DISAPPEARS (the title
 *                          block's 0.5 mm outer frame vanished entirely)
 *
 * Nothing else notices either case: with both sabotages in place
 * `scripts/check-pdf-scale.mjs` still measured the 100 mm bar at 1181.000 px and
 * every other test in `src/shared/print/` still passed. The scale check measures
 * geometry; a colour is invisible to it. These three tests are the only thing
 * standing between a theme token and a manufacturing drawing with a missing
 * line, so they are deliberately blunt — do not weaken them, and do not write
 * `var(--` in a PRODUCTION file in these folders, not even inside a comment.
 * (`*.test.ts` is excluded from the scan below for exactly that reason: this
 * very comment would otherwise fail it.)
 */
describe('no theme token reaches the print path', () => {
  // A document and a branding chosen to light up as much of the renderer as one
  // fixture can: the drawing page AND the A4 document pages, the title block (with
  // a logo, so its `<image>` branch runs rather than the wordmark fallback),
  // pinout tables, the BOM block, and a part picture (`renderPictureBlock` is
  // its own colour-emitting path and is otherwise unexercised here).
  const doc = demoDocument()
  doc.connectors[0].housing = { partNumber: 'HSG-A' }
  // A broken typed length, so the red segment-label branch is rendered too.
  doc.segments.find((s) => s.id === 'seg-1')!.specifiedLengthMm = 370
  const out = buildDrawingSet(
    doc,
    sheetMm({ paper: 'A3', orientation: 'landscape' }),
    { logoDataUri: 'data:image/png;base64,AAAA' },
    { 'HSG-A': { href: 'data:image/png;base64,AAAA', pxW: 400, pxH: 300 } }
  )

  it('no rendered page — drawing page or document page — contains a var(--token)', () => {
    // Guard the fixture first: an empty page set would pass every assertion
    // below while proving nothing.
    const sections = out.parts.flatMap((p) => p.pages.map((x) => x.section))
    expect(sections).toContain('Drawing')
    expect(sections).toContain('Bill of Materials')
    expect(sections).toContain('Wiring Table')
    expect(sections).toContain('Cutlist')
    expect(out.parts[0].pages.some((p) => p.svg.includes('data-block="picture:'))).toBe(true)
    expect(out.parts[0].pages.some((p) => p.svg.includes('fill="#d32f2f"'))).toBe(true)

    for (const [pi, part] of out.parts.entries()) {
      for (const [i, page] of part.pages.entries()) {
        expect(page.svg, `part ${pi} page ${i + 1} (${page.section}) emits a CSS custom property`)
          .not.toContain('var(--')
        // `var( --ink )` is VALID CSS and slips straight past the literal
        // above, so the second assertion is the one that actually closes the
        // rule. It can be this blunt because the print output contains no
        // `var()` of any kind — and cannot: `var()` only ever takes a custom
        // property. If that ever changes, tighten this to a regex rather than
        // deleting it.
        expect(page.svg, `part ${pi} page ${i + 1} (${page.section}) emits a var()`)
          .not.toContain('var(')
      }
      // The pages are wrapped for Chromium by `pageSetToHtml`, which adds a
      // <style> block of its own — a second, very plausible place for a token
      // to be introduced, and the exact string the print window loads.
      const html = pageSetToHtml(part, 'guard')
      expect(html, `part ${pi} print HTML emits a CSS custom property`).not.toContain('var(--')
      expect(html, `part ${pi} print HTML emits a var()`).not.toContain('var(')
    }
  })

  it('no page of the PLC schematic contains a var(--token)', () => {
    // Without the coil the set also has a page of wires that are not drawn.
    const { doc: circuit, catalog } = generatedFixture()
    circuit.circuit!.placements = circuit.circuit!.placements.filter((p) => p.unit !== 'coil')
    const result = layoutCircuit(circuit, catalog)
    const pages = buildCircuitPages(circuit, result, { logoDataUri: 'data:image/png;base64,AAAA' }, circuitPageCount(result))
    expect(pages.map((p) => p.section)).toEqual([...Array<string>(4).fill('PLC schematic'), 'Not drawn'])

    for (const page of pages) expect(page.svg, `${page.id} emits a var()`).not.toContain('var(')
    const html = pageSetToHtml({ sheet: sheetMm({ paper: 'A3', orientation: 'landscape' }), pages }, 'guard')
    expect(html, 'the print HTML of the schematic emits a var()').not.toContain('var(')
  })

  it('no source file under print/, export/ or circuit/ mentions a var(--token)', () => {
    // The rendered check above can only cover what this fixture draws, and the
    // demo document has no sleeving, twists, labels, branch points or bundles —
    // so several drawing-group colour sites are never reached by it. A source
    // scan covers every branch, including the ones no fixture executes.
    const printDir = dirname(fileURLToPath(import.meta.url))
    const roots = [printDir, join(printDir, '..', 'export'), join(printDir, '..', 'circuit')]
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        // Production sources only — a test may legitimately name the string it
        // is forbidding, as this one does.
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) files.push(p)
      }
    }
    for (const r of roots) walk(r)

    // Guard the scan itself: a walk that found nothing — a renamed folder, a
    // broken recursion — would pass the real assertion silently. 39 production
    // files today (17 under print/, 3 under export/, 19 under circuit/); the
    // floor is loose enough to survive a deletion and tight enough to catch a walk
    // that missed a folder. The named files are the biggest colour emitters.
    expect(files.length).toBeGreaterThanOrEqual(37)
    expect(files.some((f) => f.endsWith('titleBlock.ts'))).toBe(true)
    expect(files.some((f) => f.endsWith(join('print', 'tables.ts')))).toBe(true)
    expect(files.some((f) => f.endsWith('svg.ts'))).toBe(true)
    expect(files.some((f) => f.endsWith(join('circuit', 'pages.ts')))).toBe(true)
    expect(files.some((f) => f.endsWith(join('symbols', 'art.ts')))).toBe(true)

    // `var(` rather than `var(--`, for the same whitespace reason as above —
    // and these folders contain no `var(` of any kind today, so it costs
    // nothing to be blunt.
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('var('))
    expect(offenders, 'these print/export/circuit sources reference a CSS theme token').toEqual([])
  })
})

describe('pictureInfoLine', () => {
  it('says nothing when every body has a picture', () => {
    expect(pictureInfoLine(0)).toBeUndefined()
  })

  it('counts the bodies without one, singular and plural', () => {
    expect(pictureInfoLine(1)).toBe('1 body has no picture')
    expect(pictureInfoLine(4)).toBe('4 bodies have no picture')
  })
})

describe('missingSymbolsLine', () => {
  it('names the parts, and says nothing without any', () => {
    expect(missingSymbolsLine([])).toBeUndefined()
    expect(missingSymbolsLine(['EX-LAMP', 'EX-PLC'])).toBe('No symbol for: EX-LAMP, EX-PLC')
  })
})

describe('warningsCentre', () => {
  const overlap = planBoard(overlapping(), sheetMm(overlapping().drawing.sheet)).overlaps[0]

  it('says nothing when the plan is clean', () => {
    expect(warningsCentre({ warnings: [], overlaps: [] })).toBeUndefined()
  })

  it('counts the overlaps', () => {
    expect(warningsCentre({ warnings: [], overlaps: [overlap, overlap] })).toBe('⚠ 2 overlap(s)')
  })

  it('counts every item outside the drawing sheet, whatever its kind', () => {
    expect(warningsCentre({ warnings: ['outside-sheet:body:x'], overlaps: [] })).toBe(
      '⚠ 1 item(s) outside the drawing sheet — choose a larger sheet or move them'
    )
    expect(
      warningsCentre({
        warnings: ['outside-sheet:segment:s1', 'outside-sheet:block:bom:bom', 'outside-sheet:label:l'],
        overlaps: []
      })
    ).toBe('⚠ 3 item(s) outside the drawing sheet — choose a larger sheet or move them')
  })

  it('joins the two into one line', () => {
    expect(warningsCentre({ warnings: ['outside-sheet:block:pinout:c2'], overlaps: [overlap] })).toBe(
      '⚠ 1 overlap(s) · ⚠ 1 item(s) outside the drawing sheet — choose a larger sheet or move them'
    )
  })
})

describe('buildDrawingSet overlaps', () => {
  it('hands the plan’s overlaps to the export UI', () => {
    const doc = overlapping()
    const sheet = sheetMm(doc.drawing.sheet)
    const set = buildDrawingSet(doc, sheet, {})
    expect(set.overlaps.length).toBeGreaterThan(0)
    expect(set.overlaps).toEqual(planBoard(doc, sheet).overlaps)
  })
})

/** The demo with X1's pinout table dragged onto X2. */
function overlapping(): HarnessDocument {
  const doc = demoDocument()
  doc.drawing.sheetOrigin = { x: 0, y: 20 }
  doc.drawing.blocks = { pinout: { 'conn-x1': { x: 340, y: 50 } } }
  return doc
}
