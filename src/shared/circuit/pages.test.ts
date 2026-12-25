import { describe, it, expect } from 'vitest'
import type { HarnessDocument, Vec2 } from '../model/schema'
import { emptyDocument } from '../model/document'
import type { LibraryCatalog } from '../parts/catalog'
import { newLibraryPart, refOf } from '../parts/librarySchema'
import type { Rect } from '../print/sheet'
import { planUnplace } from './edit'
import { circuitFixture } from './fixture'
import { planGenerate } from './generate'
import { FRAME, SHEET, STRIP, unitRect } from './grid'
import { layoutCircuit, type CircuitResult } from './layout'
import { buildCircuitPage, buildCircuitPages, circuitPageCount, circuitPageTitles } from './pages'
import { symbolSvg } from './symbols/art'
import { SYMBOL_PINS } from './symbols/pins'
import { thickness, widthMm, type PlacedText } from './texts'
import { resolveUnits, type ResolvedUnit, type UnitSymbol } from './units'
import { pointTexts, unitTexts } from './unitTexts'

// ─────────────────────────────── documents ──────────────────────────────

function apply(doc: HarnessDocument, edit: ReturnType<typeof planGenerate>): void {
  if ('error' in edit) throw new Error(edit.error)
  edit.apply?.(doc)
}

/** The fixture with its generated layout. */
function generated(): { doc: HarnessDocument; catalog: LibraryCatalog } {
  const { doc, catalog } = circuitFixture()
  apply(doc, planGenerate(doc, resolveUnits(doc, catalog)))
  return { doc, catalog }
}

const LOGO = { logoDataUri: 'data:image/png;base64,AAAA' }

function build(doc: HarnessDocument, result: CircuitResult, pageCount = circuitPageCount(result)): string[] {
  return buildCircuitPages(doc, result, LOGO, pageCount).map((p) => p.svg)
}

/** A result with `n` wires not drawn, named by `end`. */
const undrawn = (n: number, end: (i: number) => string): CircuitResult => ({
  ...layoutCircuit(emptyDocument()),
  notDrawn: Array.from({ length: n }, (_, i) => ({ wireId: `w${i}`, name: `W${i + 1}`, from: `${end(i)}:1`, to: `${end(i)}:2`, reason: '' }))
})

/** A unit of each symbol, with the given name and pin labels. A box has terminals on all four sides. */
function unitOf(symbol: UnitSymbol, designator = 'K1', label = (pin: string): string => pin): ResolvedUnit {
  const unit = { ownerId: 'o', key: 'u', designator, symbol, role: 'other', index: 0, cols: 1, rows: 1 } as const
  if (symbol === 'junction' || symbol === 'endmark' || symbol === 'shield')
    return { ...unit, pins: [{ key: 'self', label: designator, endpoint: null, x: 20, y: 20, dir: 'any' }] }
  if (symbol !== 'box')
    return {
      ...unit,
      pins: Object.entries(SYMBOL_PINS[symbol]).map(([key, at]) => ({ key, label: label(key), endpoint: null, ...at }))
    }
  const positions = (side: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${side}${i + 1}`)
  const sides = { top: positions('T', 7), bottom: positions('B', 2), left: positions('L', 5), right: positions('R', 1) }
  const part = newLibraryPart('connector', 'EX-BOX')
  part.connector = {
    cavities: Object.values(sides).flat().map((position) => ({ position })),
    circuit: { units: [{ key: 'u', symbol: 'box', ...sides }] }
  }
  const doc = emptyDocument()
  const cavities = part.connector.cavities.map(({ position }) => ({ id: position, position, status: 'populated' as const }))
  doc.connectors = [{ id: 'o', designator, housing: refOf(part), cavities }]
  return resolveUnits(doc, { part: () => part }).list[0]
}

const FIXED = Object.keys(SYMBOL_PINS) as (keyof typeof SYMBOL_PINS)[]
const POINTS = ['junction', 'endmark', 'shield'] as const
const ALL: UnitSymbol[] = ['box', ...FIXED, ...POINTS]

// ─────────────────────────────── what is on paper ───────────────────────

interface Mark {
  tag: string
  segments: [Vec2, Vec2][]
  half: number // of the line width
  fill: string
}
interface Print {
  marks: Mark[]
  /** `box` is the room of a text, `ink` what its letters cover of it. */
  texts: { text: string; size: number; box: Rect; ink: Rect }[]
}

/** The lines and texts of an SVG, in mm on the page. The white paper is left out. */
function read(svg: string): Print {
  const marks: Mark[] = []
  const texts: Print['texts'] = []
  const groups: { x: number; y: number; turned: boolean }[] = [{ x: 0, y: 0, turned: false }]
  for (const [, close, tag, attributes, content] of svg.matchAll(/<(\/?)(\w+)([^>]*)>([^<]*)/g)) {
    const attr = (name: string): string | undefined => attributes.match(new RegExp(` ${name}="([^"]*)"`))?.[1]
    const num = (name: string): number => Number(attr(name) ?? NaN)
    const at = groups.at(-1)!
    if (tag === 'g') {
      const [, kind, x, y] = attr('transform')?.match(/^(translate|rotate)\((?:-90 )?([-\d.]+) ([-\d.]+)\)$/) ?? []
      if (close) groups.pop()
      else if (kind === 'translate') groups.push({ x: at.x + Number(x), y: at.y + Number(y), turned: false })
      else groups.push({ ...at, turned: kind === 'rotate' })
      continue
    }
    if (close || tag === 'svg' || (tag === 'rect' && num('width') === SHEET.wMm)) continue
    if (tag === 'text') {
      const size = num('font-size')
      const text = content.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
      const share = { start: 0, middle: 0.5, end: 1 }[attr('text-anchor') ?? 'start']!
      const [x, y, w, h] = [at.x + num('x'), at.y + num('y'), widthMm(text, size), thickness(1, size)]
      const box = at.turned
        ? { x: x - 0.75 * size, y: y - (1 - share) * w, w: h, h: w }
        : { x: x - share * w, y: y - 0.75 * size, w, h }
      // The first and last letter have about 0.1 mm of air, and few letters go below the baseline.
      const [up, down] = [0.72 * size, /[gjpqyQ,;()]/.test(text) ? 0.2 * size : 0]
      const ink = at.turned
        ? { x: x - up, y: box.y + 0.1, w: up + down, h: w - 0.2 }
        : { x: box.x + 0.1, y: y - up, w: w - 0.2, h: up + down }
      texts.push({ text, size, box, ink })
      continue
    }
    if (tag === 'image') continue
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(num)
    const corners: Record<string, () => [number, number][]> = {
      rect: () => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]],
      circle: () =>
        Array.from({ length: 73 }, (_, i) => (i * Math.PI) / 36).map((a) => [
          num('cx') + num('r') * Math.cos(a),
          num('cy') + num('r') * Math.sin(a)
        ]),
      polyline: () => attr('points')!.split(' ').map((p) => p.split(',').map(Number) as [number, number]),
      polygon: () => [...corners.polyline(), corners.polyline()[0]]
    }
    if (!corners[tag]) throw new Error(`<${tag}> is not read by this test`)
    const points = corners[tag]().map(([px, py]) => ({ x: at.x + px, y: at.y + py }))
    marks.push({
      tag,
      segments: points.slice(1).map((p, i) => [points[i], p]),
      half: attr('stroke') === 'none' || !attr('stroke') ? 0 : num('stroke-width') / 2,
      fill: attr('fill') ?? '#000'
    })
  }
  return { marks, texts }
}

function distance(p: Vec2, [a, b]: [Vec2, Vec2]): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
}

/** True if a mark's ink is on a point: a line, or a filled area round it. */
function covers(m: Mark, p: Vec2): boolean {
  if (m.segments.some((s) => distance(p, s) <= m.half + 1e-6)) return true
  if (m.fill === 'none') return false
  const crossings = m.segments.filter(([a, b]) => a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y))
  return crossings.length % 2 === 1
}

/** How many pieces the marks make, where those that touch are one piece. */
function pieces(marks: Mark[]): number {
  const along = ([a, b]: [Vec2, Vec2]): Vec2[] => {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1)
    return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }))
  }
  const touch = (m: Mark, o: Mark): boolean => m.segments.flatMap(along).some((p) => covers(o, p))
  let found: Mark[][] = []
  for (const m of marks) {
    const joins = found.filter((piece) => piece.some((o) => touch(m, o) || touch(o, m)))
    found = [...found.filter((piece) => !joins.includes(piece)), [m, ...joins.flat()]]
  }
  return found.length
}

/** True if a line of this half width runs into a rectangle. */
function enters([a, b]: [Vec2, Vec2], half: number, r: Rect): boolean {
  let [t0, t1] = [0, 1]
  for (const [p, q] of [
    [a.x - b.x, a.x - (r.x - half)],
    [b.x - a.x, r.x + r.w + half - a.x],
    [a.y - b.y, a.y - (r.y - half)],
    [b.y - a.y, r.y + r.h + half - a.y]
  ]) {
    if (p === 0 && q <= 0) return false
    if (p < 0) t0 = Math.max(t0, q / p)
    if (p > 0) t1 = Math.min(t1, q / p)
  }
  return t0 < t1
}

/** True if a line runs into a rectangle. */
const struck = ({ marks }: Print, r: Rect): boolean => marks.some((m) => m.segments.some((s) => enters(s, m.half, r)))
const inside = (r: Rect, area: Rect): boolean =>
  r.x >= area.x && r.y >= area.y && r.x + r.w <= area.x + area.w && r.y + r.h <= area.y + area.h
const overlap = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
/** The texts joined, without the spaces a line break takes. */
const joined = (texts: Print['texts']): string => texts.map((t) => t.text).join('').replace(/\s/g, '')

const FRAME_RECT: Rect = { x: FRAME, y: FRAME, w: SHEET.wMm - 2 * FRAME, h: SHEET.hMm - 2 * FRAME }
const STRIP_RECT: Rect = { x: FRAME, y: STRIP.y, w: SHEET.wMm - 2 * FRAME, h: STRIP.h }

// ─────────────────────────────── the symbols ────────────────────────────

describe('symbolSvg', () => {
  it.each(ALL)('%s touches each of its pins', (symbol) => {
    const unit = unitOf(symbol)
    const { marks } = read(symbolSvg(unit))
    expect(unit.pins.length).toBeGreaterThan(0)
    expect(unit.pins.filter((p) => !marks.some((m) => covers(m, p))).map((p) => p.key)).toEqual([])
  })

  it.each(FIXED)('%s has a lead from each pin into the symbol', (symbol) => {
    const { marks } = read(symbolSvg(unitOf(symbol)))
    const ends = marks.flatMap((m) => m.segments).flatMap(([a, b]) => [[a, b], [b, a]])
    const inward = { up: [0, 1], down: [0, -1], left: [1, 0], right: [-1, 0], any: [0, 0] }
    const bare = Object.entries(SYMBOL_PINS[symbol]).filter(([, p]) => {
      const [dx, dy] = inward[p.dir]
      return !ends.some(([a, b]) => a.x === p.x && a.y === p.y && (b.x - a.x) * dx + (b.y - a.y) * dy >= 3)
    })
    expect(bare).toEqual([])
  })

  it('has every lead joined to the body, and open contacts open', () => {
    const count = Object.fromEntries(ALL.map((s) => [s, pieces(read(symbolSvg(unitOf(s))).marks)]))
    expect(Object.fromEntries(Object.entries(count).filter(([, n]) => n > 1))).toEqual({
      no: 2,
      pushbutton: 2,
      breaker1: 2,
      changeover: 2,
      contact3: 4, // three fixed contacts, and the blades with their link
      breaker3: 4,
      battery: 5, // four plates and the plus sign
      pe: 3, // the two lower bars of the earth sign stand free
      sensor3: 2, // the diamond stands free in the box
      shield: 2
    })
  })

  it('draws a normally closed push button as the contact of nc with the button of pushbutton', () => {
    const shapes = (symbol: UnitSymbol): string[] => symbolSvg(unitOf(symbol)).match(/<(polyline|rect|circle)[^>]*>/g)!
    const [closed, open] = [shapes('pushbutton-nc'), shapes('pushbutton')]
    expect(closed).toEqual(expect.arrayContaining(shapes('nc')))
    const own = closed.filter((s) => !shapes('nc').includes(s))
    const button = open.filter((s) => !shapes('no').includes(s))
    // The same two lines, but for where the rod meets the blade.
    expect([own.length, button.length]).toEqual([2, 2])
    expect(own.filter((s) => button.includes(s))).toHaveLength(1)
  })

  it.each(['box', ...FIXED] as const)('%s stays in its rectangle', (symbol) => {
    const unit = unitOf(symbol)
    const rect = unitRect(unit, 0, 0)!
    const [x, y] = [rect.x - 10, rect.y - 40]
    const points = read(symbolSvg(unit)).marks.flatMap((m) => m.segments.flat())
    expect(points.filter((p) => p.x < x || p.y < y || p.x > x + rect.w || p.y > y + rect.h)).toEqual([])
  })

  it.each(POINTS)('%s stays within 2 mm of its point', (symbol) => {
    const { marks, texts } = read(symbolSvg(unitOf(symbol)))
    const far = marks.flatMap((m) => m.segments.flat().map((p) => Math.hypot(p.x - 20, p.y - 20) + m.half))
    expect(Math.max(...far)).toBeLessThanOrEqual(2)
    expect(texts).toEqual([])
  })

  it.each(ALL)('%s keeps clear of the texts beside it', (symbol) => {
    const labels: ((pin: string) => string)[] = [() => '13', () => 'COM', () => 'IN 24V']
    for (const name of ['K1', 'KM12A', 'MMMM1234WW', 'KLEMMLEISTE-X12'])
      for (const ref of [null, '12.9'])
        for (const label of labels) {
          const unit = unitOf(symbol, name, label)
          const art = read(symbolSvg(unit))
          const rect = unitRect(unit, 0, 0)
          const texts = rect
            ? unitTexts(unit, { x: 0, y: 0 }, { ...rect, x: rect.x - 10, y: rect.y - 40 }, ref).texts
            : pointTexts(unit, { x: 20, y: 20 }).flat()
          expect(texts.length).toBeGreaterThan(0)
          expect(texts.filter((t) => struck(art, t.box)).map((t) => `${name} ${ref}: ${t.text}`)).toEqual([])
          expect(texts.filter((t) => art.texts.some((o) => overlap(o.box, t.box)))).toEqual([])
        }
  })

  it.each(ALL)('%s has its own texts clear of its lines', (symbol) => {
    const art = read(symbolSvg(unitOf(symbol)))
    expect(art.texts.filter((t) => struck(art, t.box))).toEqual([])
  })

  it('draws no two symbols alike', () => {
    // The order of the shapes does not show, nor does a line in parts.
    const picture = (s: UnitSymbol): string => {
      const { marks, texts } = read(symbolSvg(unitOf(s)))
      const at = (x: number, y: number): string => (marks.some((m) => covers(m, { x, y })) ? '#' : ' ')
      const rows = Array.from({ length: 91 }, (_, j) => Array.from({ length: 101 }, (_, i) => at(5 + i * 0.3, 7.5 + j * 0.25)).join(''))
      return [...rows, ...texts.map((t) => t.text)].join('\n')
    }
    expect(new Set(ALL.map(picture)).size).toBe(ALL.length)
  })

  it('draws a box as large as its unit', () => {
    const unit = unitOf('box')
    expect([unit.cols, unit.rows]).toEqual([3, 2])
    expect(symbolSvg(unit)).toContain('x="5" y="7.5" width="110" height="60"')
  })

  it('joins the poles of a 3-pole device with a dashed line', () => {
    for (const symbol of ['contact3', 'breaker3'] as const) {
      const dashed: string[] = symbolSvg(unitOf(symbol)).match(/<[^>]*stroke-dasharray[^>]*>/g) ?? []
      expect(dashed).toHaveLength(1)
      const [[a, b]] = read(dashed[0]).marks[0].segments
      expect(a.y).toBe(b.y)
      expect(b.x - a.x).toBeCloseTo(25, 6)
    }
  })
})

// ─────────────────────────────── the pages ──────────────────────────────

describe('buildCircuitPages', () => {
  const { doc, catalog } = generated()
  const result = layoutCircuit(doc, catalog)
  const pages = build(doc, result)

  const unplaced = structuredClone(doc)
  apply(unplaced, planUnplace(unplaced, { ownerId: 'conn-K1', unit: 'coil' }))
  const lessResult = layoutCircuit(unplaced, catalog)
  const less = build(unplaced, lessResult)

  const bareResult = layoutCircuit(doc)
  /** Pages of every kind, with what each sheet page shows. */
  const every = [
    ...pages.map((svg, i) => ({ svg, sheet: result.sheets[i] })),
    ...less.map((svg, i) => ({ svg, sheet: lessResult.sheets[i] })),
    ...build(doc, bareResult).map((svg, i) => ({ svg, sheet: bareResult.sheets[i] }))
  ]

  it('gives one page per sheet, on A3 landscape', () => {
    expect(circuitPageCount(result)).toBe(4)
    expect(pages).toHaveLength(4)
    for (const svg of pages) expect(svg).toContain('width="420mm" height="297mm" viewBox="0 0 420 297"')
    expect(pages.join()).not.toContain('Not drawn')
  })

  it('adds a page that lists the wires not drawn', () => {
    expect(circuitPageCount(lessResult)).toBe(5)
    expect(less).toHaveLength(5)
    const lines = read(less[4]).texts.map((t) => t.text)
    expect(lines).toContain('Not drawn: 2 wires')
    expect(lines).toContain('W21 A1:Q1 – K1:A1')
    expect(lines).toContain('W22 K1:A2 – XM1')
    // The strip is on it too.
    expect(lines).toContain('Not drawn')
    expect(lines).toContain('sheet 5 of 5')
    expect(less.slice(0, 4).join()).not.toContain('Not drawn')
  })

  it('is the same every time', () => {
    expect(build(doc, layoutCircuit(doc, catalog))).toEqual(pages)
    const copy = JSON.parse(JSON.stringify(unplaced)) as HarnessDocument
    expect(build(copy, layoutCircuit(copy, circuitFixture().catalog))).toEqual(less)
    expect(new Set(buildCircuitPages(unplaced, lessResult, {}, 5).map((p) => p.id)).size).toBe(5)
  })

  it('numbers the sheets in the whole set', () => {
    build(doc, result, 9).forEach((svg, i) => expect(svg).toContain(`>sheet ${i + 1} of 9<`))
    expect(build(unplaced, lessResult, 9)[4]).toContain('>sheet 5 of 9<')
  })

  it('draws black on white', () => {
    const colours = every.flatMap(({ svg }) => [...svg.matchAll(/(?:stroke|fill)="([^"]*)"/g)].map((m) => m[1]))
    expect([...new Set(colours)].sort()).toEqual(['#000', '#fff', 'none'])
    // No other way to set a colour, and no shape that is black because nobody said otherwise.
    for (const { svg } of every) {
      expect(svg).not.toMatch(/style=|<style|class=|currentColor/)
      for (const [shape] of svg.matchAll(/<(?:rect|circle|polyline|polygon)[^>]*>/g)) expect(shape).toContain(' fill="')
    }
  })

  it('prints every text of the layout once, where the layout has it', () => {
    for (const { svg, sheet } of every) {
      if (!sheet) continue
      const printed = read(svg).texts
      const there = (t: PlacedText): Print['texts'] =>
        printed.filter(
          ({ text, size, box }) =>
            text === t.text &&
            size === t.size &&
            (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(box[k] - t.box[k]) < 0.011)
        )
      expect(sheet.texts.filter((t) => there(t).length !== 1)).toEqual([])
      expect(sheet.texts.some((t) => t.rotated)).toBe(sheet.texts.length > 0 && svg.includes('rotate(-90 '))
    }
  })

  it('has no text on a line, on another text or outside the frame', () => {
    for (const { svg, sheet } of every) {
      // Units that overlap, as here without the library, are named in `crowded`.
      if (sheet?.crowded.length) continue
      const print = read(svg)
      const { texts } = print
      expect(texts.filter((t) => struck(print, t.ink)).map((t) => t.text)).toEqual([])
      const on = texts.flatMap((t, i) => texts.slice(i + 1).filter((o) => overlap(t.box, o.box)).map((o) => `${t.text} on ${o.text}`))
      expect(on).toEqual([])
      const outside = texts.filter((t) => !inside(t.box, FRAME_RECT))
      expect(joined(outside)).toContain('Thisdocumentcontainsconfidential')
      for (const t of outside) expect(inside(t.box, { x: FRAME, y: SHEET.hMm - FRAME, w: FRAME_RECT.w, h: 6 })).toBe(true)
    }
  })

  it('draws rails thicker than wires, and wires thicker than symbols', () => {
    const { marks } = read(pages[0])
    const along = (points: Vec2[]): Mark =>
      marks.find((m) => m.tag === 'polyline' && points.slice(0, 2).every((p) => covers(m, p)))!
    const { rails, wires } = result.sheets[0]
    const rail = marks.find((m) => m.segments.length === 1 && m.segments[0].every((p) => p.y === rails[0].y))!
    const symbol = read(symbolSvg(unitOf('no'))).marks[0]
    const wire = along(wires.find((w) => w.part === 'whole')!.points)
    expect(rail.half).toBeGreaterThan(wire.half)
    expect(wire.half).toBeGreaterThan(symbol.half)
    expect(symbol.half).toBeGreaterThanOrEqual(0.09)
  })

  it('draws every rail, wire, dot and symbol of the layout', () => {
    for (const { svg, sheet } of every) {
      if (!sheet) continue
      const { marks } = read(svg)
      const drawn = (a: Vec2, b: Vec2): boolean =>
        marks.some((m) => m.half > 0 && [0.1, 0.3, 0.5].every((t) => covers(m, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })))
      for (const { y } of sheet.rails) expect(drawn({ x: 11, y }, { x: 409, y })).toBe(true)
      for (const w of sheet.wires)
        w.points.slice(1).forEach((p, i) => expect(drawn(w.points[i], p), `${w.wireId} ${w.part}`).toBe(true))
      for (const d of sheet.dots) {
        const dot = marks.find((m) => m.tag === 'circle' && m.fill === '#000' && covers(m, d))
        expect(dot, `dot at ${d.x},${d.y}`).toBeDefined()
      }
      for (const { unit, x, y } of sheet.units) expect(svg).toContain(`<g transform="translate(${x} ${y})">${symbolSvg(unit)}</g>`)
      for (const { rect } of sheet.tables) expect(svg).toContain(`<rect x="${rect.x}" y="${rect.y}"`)
    }
  })

  it('ends each arrow in a head with its tip at the last point', () => {
    let heads = 0
    for (const { svg, sheet } of every) {
      if (!sheet) continue
      const polygons = read(svg).marks.filter((m) => m.tag === 'polygon')
      const arrows = sheet.wires.filter((w) => w.arrow)
      expect(polygons).toHaveLength(arrows.length)
      arrows.forEach(({ points }, i) => {
        const [knee, tip] = points.slice(-2)
        const d = { x: Math.sign(tip.x - knee.x), y: Math.sign(tip.y - knee.y) }
        const { fill, segments } = polygons[i]
        expect(fill).toBe('#000')
        const corners = segments.map(([p]) => p)
        const along = corners.map((p) => (p.x - tip.x) * d.x + (p.y - tip.y) * d.y)
        const across = corners.map((p) => Math.abs((p.x - tip.x) * d.y - (p.y - tip.y) * d.x))
        expect(corners.filter((p) => p.x === tip.x && p.y === tip.y)).toHaveLength(1)
        expect(Math.max(...along)).toBe(0)
        expect(Math.min(...along)).toBeLessThanOrEqual(-1.5)
        // The text beside an arrow starts 0.9 mm from it, and the shortest last piece is 2.5 mm.
        expect(Math.max(...across)).toBeGreaterThanOrEqual(0.5)
        expect(Math.max(...across)).toBeLessThanOrEqual(0.8)
        expect(Math.min(...along)).toBeGreaterThanOrEqual(-2.5)
        heads++
      })
    }
    expect(heads).toBeGreaterThan(10)
  })

  it('has the column numbers above and below the cells, in the middle of each column', () => {
    for (const svg of pages) {
      const digits = read(svg).texts.filter((t) => /^\d$/.test(t.text))
      for (const [top, bottom] of [[FRAME, 16], [STRIP.y, STRIP.y + 5]]) {
        const row = digits.filter((t) => t.box.y >= top && t.box.y + t.box.h <= bottom)
        expect(row.map((t) => t.text).join('')).toBe('0123456789')
        row.forEach((t, i) => expect(t.box.x + t.box.w / 2).toBeCloseTo(30 + 40 * i, 1))
      }
    }
  })

  it('has the title block in the strip', () => {
    const filled = structuredClone(doc)
    filled.drawing.titleBlock = {
      title: 'Example machine',
      partNumber: 'EX-1000',
      revision: 'B2',
      drawnBy: { name: 'A. Drafter', date: '2026-12-25' },
      confidentiality: 'Do not copy.'
    }
    filled.circuit!.sheets[1].title = 'Second sheet'
    const svg = build(filled, layoutCircuit(filled, catalog))[1]
    const { texts } = read(svg)
    const strip = texts.filter((t) => inside(t.box, STRIP_RECT)).map((t) => t.text)
    for (const text of ['Example machine', 'EX-1000', 'B2', 'A. Drafter', '2026-12-25', 'Second sheet', 'sheet 2 of 4'])
      expect(strip.filter((t) => t === text)).toHaveLength(1)
    expect(svg).toContain(`href="${LOGO.logoDataUri}"`)
    expect(buildCircuitPages(filled, result, {}, 4)[0].svg).not.toContain('<image')
    const under = texts.find((t) => t.text === 'Do not copy.')!
    expect(under.box.y).toBeGreaterThanOrEqual(SHEET.hMm - FRAME)
  })

  it('never cuts a text of the strip, however long it is', () => {
    const long = structuredClone(doc)
    const words = (n: number, w: string): string => `${w} `.repeat(Math.ceil(n / (w.length + 1))).slice(0, n - 1) + 'Z'
    const block = {
      title: words(200, 'Wiring of <&> WMW'),
      partNumber: 'EX-'.repeat(66) + 'ZZ',
      revision: 'R'.repeat(200),
      drawnBy: { name: words(200, 'Somebody'), date: '2026-12-25 '.repeat(18) + 'Z' },
      confidentiality: words(1200, 'Confidential')
    }
    long.drawing.titleBlock = block
    long.circuit!.sheets.forEach((s) => (s.title = 'W'.repeat(200)))
    for (const svg of build(long, layoutCircuit(long, catalog))) {
      const print = read(svg)
      const { texts } = print
      expect(svg).not.toContain('…')
      const strip = joined(texts.filter((t) => overlap(t.box, STRIP_RECT)))
      for (const text of [block.title, block.partNumber, block.revision, block.drawnBy.name, block.drawnBy.date, 'W'.repeat(200)])
        expect(strip).toContain(text.replace(/\s/g, ''))
      const under = texts.filter((t) => !inside(t.box, FRAME_RECT))
      expect(joined(under)).toBe(block.confidentiality.replace(/\s/g, ''))
      for (const t of under) expect(inside(t.box, { x: FRAME, y: SHEET.hMm - FRAME, w: FRAME_RECT.w, h: 7 })).toBe(true)
      // In its own cell: on no line of the strip, and on no other text.
      expect(texts.filter((t) => struck(print, t.ink)).map((t) => t.text)).toEqual([])
      texts.forEach((t, i) => expect(texts.slice(i + 1).filter((o) => overlap(t.box, o.box))).toEqual([]))
    }
  })

  it('escapes a name', () => {
    const odd = structuredClone(unplaced)
    odd.connectors.find((c) => c.designator === 'K1')!.designator = '<&>'
    const oddPages = build(odd, layoutCircuit(odd, catalog))
    expect(oddPages[0]).toContain('>-&lt;&amp;&gt;<')
    expect(oddPages[4]).toContain('>W21 A1:Q1 – &lt;&amp;&gt;:A1<')
    for (const svg of oddPages) expect(svg).not.toContain('<&>')
  })

  it('does not print what is crowded', () => {
    const reasons = bareResult.sheets.flatMap((s) => s.crowded)
    expect(reasons.length).toBeGreaterThan(0)
    const texts = joined(build(doc, bareResult).flatMap((svg) => read(svg).texts))
    for (const reason of reasons) expect(texts).not.toContain(reason.replace(/\s/g, ''))
  })
})

describe('the Not drawn list', () => {
  const list = (result: CircuitResult): Print[] => build(emptyDocument(), result).map(read)

  it('has four columns of 60 on a page', () => {
    expect(circuitPageCount(undrawn(240, (i) => `K${i}`))).toBe(1)
    const result = undrawn(241, (i) => `K${i}`)
    expect(circuitPageCount(result)).toBe(2)
    const [first, second] = list(result)
    const rows = (p: Print): Print['texts'] => p.texts.filter((t) => t.text.includes(' – '))
    expect(rows(first)).toHaveLength(240)
    expect(new Set(rows(first).map((t) => t.box.x)).size).toBe(4)
    expect(new Set(rows(first).map((t) => t.box.y)).size).toBe(60)
    expect(rows(second).map((t) => t.text)).toEqual(['W241 K240:1 – K240:2'])
    for (const p of [first, second]) expect(p.texts.filter((t) => t.text.startsWith('Not drawn: 241 wires'))).toHaveLength(1)
  })

  it('says one wire', () => {
    expect(list(undrawn(1, () => 'K1'))[0].texts.map((t) => t.text)).toContain('Not drawn: 1 wire')
  })

  it.each([
    ['one long word', 70, 'MW'.repeat(45)],
    ['more than a column', 3, 'MW '.repeat(2000)]
  ])('wraps a name of %s and never cuts it', (_, count, long) => {
    const result = undrawn(count, (i) => `<&>${i}${long}`)
    const prints = list(result)
    expect(prints).toHaveLength(circuitPageCount(result))
    const all = joined(prints.flatMap((p) => p.texts.filter((t) => t.size === 2.5 && t.box.y < STRIP.y)))
    for (const { name, from, to } of result.notDrawn) expect(all).toContain(`${name}${from}–${to}`.replace(/\s/g, ''))
    // The number is in one piece, before everything else.
    const starts = prints.flatMap((p) => p.texts.filter((t) => t.size === 2.5 && /^W\d+( |$)/.test(t.text)))
    expect(starts).toHaveLength(count)
    for (const p of prints) {
      expect(p.texts.filter((t) => struck(p, t.ink)).map((t) => t.text)).toEqual([])
      p.texts.forEach((t, i) => expect(p.texts.slice(i + 1).filter((o) => overlap(t.box, o.box))).toEqual([]))
      expect(Math.min(...p.texts.map((t) => t.size))).toBeGreaterThanOrEqual(1.8)
    }
  })
})

describe('one page of the schematic', () => {
  it('is the page of that number in the set, sheet or list', () => {
    const { doc, catalog } = generated()
    apply(doc, planUnplace(doc, { ownerId: 'conn-K1' }))
    const result = layoutCircuit(doc, catalog)
    const all = buildCircuitPages(doc, result, LOGO, 9)
    expect(all.map((p) => p.section).at(-1)).toBe('Not drawn')
    expect(all.map((_, i) => buildCircuitPage(doc, result, LOGO, 9, i + 1))).toEqual(all)
  })

  it('has a title, for its tab', () => {
    const { doc, catalog } = generated()
    expect(circuitPageTitles(layoutCircuit(doc, catalog))).toEqual(doc.circuit!.sheets.map((s) => s.title))
    apply(doc, planUnplace(doc, { ownerId: 'conn-K1' }))
    expect(circuitPageTitles(layoutCircuit(doc, catalog)).at(-1)).toBe('Not drawn')
  })
})
