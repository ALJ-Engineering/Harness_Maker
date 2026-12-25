import type { EntityRef } from '../drc/types'
import {
  BODY_DOT_R,
  nearestOnPolyline,
  nearestOnRect,
  textKey,
  type FbBody,
  type FbLayout,
  type FbText
} from '../model/formboard'
import type { HarnessDocument, Id, Vec2 } from '../model/schema'
import type { PlacedBlock } from './board'
import { nameOf, segmentEnds } from './names'
import type { Rect } from './sheet'

/**
 * What prints on top of what on the drawing page: `planBoard` runs this over its
 * final geometry, and the canvas badge, the DRC panel, the export dialog and the
 * CLI all read the result (`BoardPlan.overlaps`).
 *
 * Not everything that touches is a fault, so three things are left out:
 *   - a text against the wire or dot it BELONGS to: the auto layout sets a run's
 *     length across a vertical run on purpose;
 *   - wires that cross, or fan out from one point: only a wire lying ALONG
 *     another hides it;
 *   - whatever is off the sheet, which does not print and is already flagged as
 *     `outside-sheet`.
 */

/** One thing on the drawing, as a finding names it. */
export interface BoardItem {
  ref: EntityRef
  /** Lower-case, for the middle of a sentence: `pinout table for X1`. */
  name: string
}

/** Two things printed on top of each other. The title block, which cannot be moved, is always `b`. */
export interface BoardOverlap {
  a: BoardItem
  b: BoardItem
  /** Where they overlap, model mm. */
  at: Rect
}

/** `EntityRef.id` of the title block (`kind: 'block'`). */
export const TITLE_BLOCK_REF_ID = 'titleBlock'

/** Less than this (mm) on top of each other is touching, not overlapping. Text widths are estimates. */
const TOLERANCE = 0.5
/** A glyph's height above its baseline, in ems: a text box has air above and below it. */
const CAP_HEIGHT = 0.75
/** Half the drawn width (mm) of a wire, a bundle band, and a sleeve or twist band (`renderDrawingGroup`). */
const WIRE_HALF = 0.5
const BUNDLE_HALF = 1.5
const BAND_HALF = 2
/** Two wires closer than this (mm) read as one line… */
const ALONG_GAP = 1
/** …and over this length (mm), or most of a shorter wire, one hides the other. */
const ALONG_MIN = 20
const ALONG_MIN_FRACTION = 0.8
/** Longest quote of a text in a finding. */
const MAX_QUOTE = 40

interface Line {
  a: Vec2
  b: Vec2
  half: number
}

type Shape =
  | { kind: 'rect'; rect: Rect }
  | { kind: 'dot'; at: Vec2; r: number }
  /** `lines[0]` is the wire itself, the rest its sleeve and twist bands. */
  | { kind: 'run'; lines: Line[] }

interface Drawn extends BoardItem {
  key: string
  shape: Shape
  /** Keys of what this belongs to and may therefore lie on. */
  belongsTo: string[]
}

const keyOf = (ref: EntityRef): string => `${ref.kind}:${ref.id}`
const segmentKey = (id: Id): string => keyOf({ kind: 'segment', id })
const branchKey = (id: Id): string => keyOf({ kind: 'branchPoint', id })

// ── Geometry ─────────────────────────────────────────────────────────────────

/** The part of a→b inside the rect as fractions of its length, or null: a Liang–Barsky clip. */
export function clipLine(a: Vec2, b: Vec2, r: Rect): [number, number] | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const p = [-dx, dx, -dy, dy]
  const q = [a.x - r.x, r.x + r.w - a.x, a.y - r.y, r.y + r.h - a.y]
  let t0 = 0
  let t1 = 1
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      // Parallel to this slab: outside it means no intersection at all.
      if (q[i] < 0) return null
    } else {
      const t = q[i] / p[i]
      if (p[i] < 0) {
        if (t > t1) return null
        if (t > t0) t0 = t
      } else {
        if (t < t0) return null
        if (t < t1) t1 = t
      }
    }
  }
  return [t0, t1]
}

const lengthOf = (l: Line): number => Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y)
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by })
const boxAround = (p: Vec2, r: number): Rect => ({ x: p.x - r, y: p.y - r, w: 2 * r, h: 2 * r })

/** The rects' common area; negative sizes when they are apart. */
function common(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }
}

/** The box around the part `[t0, t1]` of a line, at its drawn width. */
function stretchBox(l: Line, [t0, t1]: [number, number]): Rect {
  const at = (t: number): Vec2 => ({ x: l.a.x + (l.b.x - l.a.x) * t, y: l.a.y + (l.b.y - l.a.y) * t })
  const p = at(t0)
  const q = at(t1)
  return grow({ x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y) }, l.half)
}

function rectOnRun(r: Rect, lines: Line[]): Rect | null {
  for (const l of lines) {
    const part = clipLine(l.a, l.b, grow(r, l.half - TOLERANCE))
    if (part && (part[1] - part[0]) * lengthOf(l) > TOLERANCE) return common(stretchBox(l, part), r)
  }
  return null
}

function dotOnRun(at: Vec2, r: number, lines: Line[]): Rect | null {
  const hit = lines.some((l) => {
    const p = nearestOnPolyline([l.a, l.b], at)!
    return Math.hypot(p.x - at.x, p.y - at.y) < r + l.half - TOLERANCE
  })
  return hit ? boxAround(at, r) : null
}

/** Where one wire lies along the other: the shorter, clipped to a strip around the longer. */
function runAlongRun(p: Line, q: Line): Rect | null {
  const [short, long] = lengthOf(p) <= lengthOf(q) ? [p, q] : [q, p]
  const len = lengthOf(long)
  if (lengthOf(short) === 0) return null
  const ux = (long.b.x - long.a.x) / len
  const uy = (long.b.y - long.a.y) / len
  /** Distance along the longer wire, and off to its side. */
  const local = (v: Vec2): Vec2 => {
    const dx = v.x - long.a.x
    const dy = v.y - long.a.y
    return { x: dx * ux + dy * uy, y: dy * ux - dx * uy }
  }
  const part = clipLine(local(short.a), local(short.b), { x: 0, y: -ALONG_GAP, w: len, h: 2 * ALONG_GAP })
  if (!part) return null
  const enough = Math.min(ALONG_MIN, ALONG_MIN_FRACTION * lengthOf(short))
  return (part[1] - part[0]) * lengthOf(short) >= enough ? stretchBox(short, part) : null
}

/** Where the two shapes overlap, or null. */
function overlapOf(p: Shape, q: Shape): Rect | null {
  if (p.kind === 'rect') {
    if (q.kind === 'rect') {
      const c = common(p.rect, q.rect)
      return c.w > TOLERANCE && c.h > TOLERANCE ? c : null
    }
    if (q.kind === 'run') return rectOnRun(p.rect, q.lines)
    const near = nearestOnRect(p.rect, q.at)
    return Math.hypot(near.x - q.at.x, near.y - q.at.y) < q.r - TOLERANCE ? boxAround(q.at, q.r) : null
  }
  if (q.kind === 'rect') return overlapOf(q, p)
  if (p.kind === 'dot') {
    if (q.kind === 'run') return dotOnRun(p.at, p.r, q.lines)
    return Math.hypot(p.at.x - q.at.x, p.at.y - q.at.y) < p.r + q.r - TOLERANCE ? boxAround(p.at, p.r) : null
  }
  return q.kind === 'run' ? runAlongRun(p.lines[0], q.lines[0]) : overlapOf(q, p)
}

// ── What is on the drawing ───────────────────────────────────────────────────

const BODY_REF: Record<FbBody['kind'], EntityRef['kind']> = {
  connector: 'connector',
  terminal: 'freeTerminal',
  splice: 'splice'
}

function blockItem(doc: HarnessDocument, b: PlacedBlock): Drawn {
  const forBody = b.kind === 'pinout' || b.kind === 'picture'
  const ref: EntityRef = { kind: 'block', id: forBody ? `${b.kind}:${b.id}` : b.kind }
  const name = {
    pinout: `pinout table for ${nameOf(doc, b.id)}`,
    picture: `picture of ${nameOf(doc, b.id)}`,
    bom: 'BOM block',
    tolerance: 'length tolerance table'
  }[b.kind]
  return { ref, name, key: keyOf(ref), shape: { kind: 'rect', rect: b.rect }, belongsTo: [] }
}

const quote = (s: string): string => `"${s.length > MAX_QUOTE ? `${s.slice(0, MAX_QUOTE - 1)}…` : s}"`

/** What each text is called and which wires or dots it belongs to, by its `textKey`. */
function textOwners(doc: HarnessDocument, layout: FbLayout): Map<string, { name: (text: string) => string; belongsTo: string[] }> {
  const out = new Map<string, { name: (text: string) => string; belongsTo: string[] }>()
  for (const b of layout.bodies)
    out.set(textKey.body(b.id), {
      name: (t) => `designator ${quote(t)}`,
      belongsTo: [keyOf({ kind: BODY_REF[b.kind], id: b.id })]
    })
  const bundles = new Set(layout.segments.filter((s) => s.bundle).map((s) => s.id))
  for (const s of doc.segments) {
    const of = segmentEnds(doc, s)
    const belongsTo = [segmentKey(s.id)]
    const what = bundles.has(s.id) ? 'wire count' : 'length'
    out.set(textKey.length(s.id), { name: (t) => `${what} ${quote(t)} of ${of}`, belongsTo })
    out.set(textKey.bundleLength(s.id), { name: (t) => `length ${quote(t)} of ${of}`, belongsTo })
  }
  for (const s of doc.sleeving)
    s.span.segmentIds.forEach((id, piece) =>
      out.set(textKey.sleeve(s.id, piece), { name: (t) => `sleeve text ${quote(t)}`, belongsTo: [segmentKey(id)] })
    )
  for (const t of doc.twists)
    out.set(textKey.twist(t.id), { name: (x) => `twist text ${quote(x)}`, belongsTo: t.span.segmentIds.map(segmentKey) })
  for (const l of doc.labels) {
    const t = l.target
    const belongsTo = l.anchor
      ? [segmentKey(l.anchor.segmentId)]
      : t.type === 'branchPoint'
        ? [branchKey(t.branchId)]
        : t.type === 'branch'
          ? [segmentKey(t.segmentId)]
          : (doc.wireRoutes.find((r) => t.type === 'wire' && r.wireId === t.wireId)?.path ?? []).map(segmentKey)
    // The label's own text, without the "Flag: " its kind puts in front of it on the drawing.
    out.set(textKey.label(l.id), { name: () => `label ${quote(l.text)}`, belongsTo })
  }
  return out
}

/** A text by its glyphs, not its box: the air above and below a line hides nothing. */
const inkOf = (t: FbText): Rect => ({
  x: t.box.x,
  y: t.box.y + t.baseline - CAP_HEIGHT * t.fontMm,
  w: t.box.w,
  h: CAP_HEIGHT * t.fontMm
})

function drawnItems(doc: HarnessDocument, layout: FbLayout, blocks: PlacedBlock[], titleBlock: Rect): Drawn[] {
  const out: Drawn[] = blocks.map((b) => blockItem(doc, b))

  const owners = textOwners(doc, layout)
  for (const t of layout.texts) {
    const o = owners.get(t.key)
    const ref: EntityRef = { kind: 'text', id: t.key }
    out.push({
      ref,
      key: keyOf(ref),
      name: o?.name(t.text) ?? `text ${quote(t.text)}`,
      shape: { kind: 'rect', rect: inkOf(t) },
      belongsTo: o?.belongsTo ?? []
    })
  }

  for (const b of layout.bodies) {
    const ref: EntityRef = { kind: BODY_REF[b.kind], id: b.id }
    out.push({ ref, key: keyOf(ref), name: nameOf(doc, b.id), shape: { kind: 'dot', at: b.pos, r: BODY_DOT_R }, belongsTo: [] })
  }
  for (const b of layout.branchPoints) {
    const ref: EntityRef = { kind: 'branchPoint', id: b.id }
    out.push({ ref, key: keyOf(ref), name: 'branch point', shape: { kind: 'dot', at: b.pos, r: BODY_DOT_R }, belongsTo: [] })
  }

  const bands = new Map<Id, Line[]>()
  for (const t of layout.treatments)
    t.segmentIds.forEach((id, i) => {
      const a = t.points[i]
      const b = t.points[i + 1]
      if (a && b) bands.set(id, [...(bands.get(id) ?? []), { a, b, half: BAND_HALF }])
    })
  const bodyRef = new Map(layout.bodies.map((b) => [b.id, keyOf({ kind: BODY_REF[b.kind], id: b.id })]))
  const segments = new Map(doc.segments.map((s) => [s.id, s]))
  for (const s of layout.segments) {
    const seg = segments.get(s.id)
    const ref: EntityRef = { kind: 'segment', id: s.id }
    out.push({
      ref,
      key: keyOf(ref),
      name: `segment ${seg ? segmentEnds(doc, seg) : s.id}`,
      shape: { kind: 'run', lines: [{ a: s.a, b: s.b, half: s.bundle ? BUNDLE_HALF : WIRE_HALF }, ...(bands.get(s.id) ?? [])] },
      belongsTo: (seg ? [seg.from, seg.to] : []).map((n) => (n.type === 'branch' ? branchKey(n.branchId) : (bodyRef.get(n.refId) ?? '')))
    })
  }

  // Last, so that it is always the second of a pair.
  const ref: EntityRef = { kind: 'block', id: TITLE_BLOCK_REF_ID }
  out.push({ ref, key: keyOf(ref), name: 'title block', shape: { kind: 'rect', rect: titleBlock }, belongsTo: [] })
  return out
}

/**
 * Every pair of things that print on top of each other. A block over a wire or a
 * dot AND over that same thing's own text is one overlap, not two: moving the
 * block clears both.
 */
export function boardOverlaps(
  doc: HarnessDocument,
  layout: FbLayout,
  blocks: PlacedBlock[],
  titleBlock: Rect,
  sheet: Rect
): BoardOverlap[] {
  const items = drawnItems(doc, layout, blocks, titleBlock)
  const found: { a: Drawn; b: Drawn; at: Rect }[] = []
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]
      const b = items[j]
      const at = overlapOf(a.shape, b.shape)
      if (!at || a.belongsTo.includes(b.key) || b.belongsTo.includes(a.key)) continue
      const printed = common(at, sheet)
      if (printed.w > 0 && printed.h > 0) found.push({ a, b, at })
    }
  }
  const covered = new Map<string, Set<string>>()
  const cover = (block: Drawn, other: Drawn): void => {
    if (block.ref.kind === 'block') covered.set(block.key, (covered.get(block.key) ?? new Set()).add(other.key))
  }
  for (const { a, b } of found) {
    cover(a, b)
    cover(b, a)
  }
  const repeats = (block: Drawn, text: Drawn): boolean =>
    text.ref.kind === 'text' && text.belongsTo.some((k) => covered.get(block.key)?.has(k))
  return found
    .filter(({ a, b }) => !repeats(a, b) && !repeats(b, a))
    .map(({ a, b, at }) => ({ a: { ref: a.ref, name: a.name }, b: { ref: b.ref, name: b.name }, at }))
}
