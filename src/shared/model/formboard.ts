import type { HarnessDocument, Id, Vec2, RouteNode, Span, LabelKind } from './schema'
import { routeNodeKey, segmentLengthMm, effectiveSegmentLengthMm, segmentLengthBroken } from './geometry'
import { computeBom, bomItemsForParts, bomItemForPiece, sleevePieces, wireRefIndex, type BomLine } from '../export/bom'
import { bodyPartNumbers } from './bodyParts'
import { LABEL_FONT, MIN_FONT, estTextWidthMm, placementPos } from './anchors'
import { describeSleeving } from './describe'

// Text metrics and the anchor lookup live in anchors.ts — the single source of
// truth shared with geometry.ts so drawn lines and measured lengths cannot
// diverge. Re-exported here because callers (svg.ts, renderer nodes, tests)
// import them from the formboard module.
export { PT_TO_MM, MIN_FONT, LABEL_FONT, estTextWidthMm, natCompare } from './anchors'

/** Printed radius of a body dot (mm) — the branch-point glyph, so the builder sees one kind of node. */
export const BODY_DOT_R = 1.8
/** Body label text anchor relative to the dot (mm): right of and slightly above it. */
export const BODY_LABEL_OFFSET: Vec2 = { x: 3, y: -3.5 }

/**
 * Constant mm offset from an anchored label's on-wire bead to its text origin —
 * keeps the text clear of the wire while the bead slides along the segment. The
 * only label degree-of-freedom is the slide (fraction); this offset is fixed.
 */
export const LABEL_OFFSET: Vec2 = { x: 3, y: -7 }

/** Human-readable label-kind names (used in the SVG text and the panel dropdown). */
export const LABEL_KIND_LABELS: Record<LabelKind, string> = {
  callout: 'Callout',
  wireMarker: 'Wire marker',
  flag: 'Flag',
  heatshrinkPrint: 'Heatshrink print'
}

/** Print/tooltip text for a label: "Kind: text" (e.g. "Heatshrink print: CAN H"). */
export function labelDisplayText(kind: LabelKind, text: string): string {
  const k = LABEL_KIND_LABELS[kind]
  return text ? `${k}: ${text}` : k
}

export interface FbBody {
  id: Id
  kind: 'connector' | 'terminal' | 'splice'
  /** Dot centre = `placement.pos`. */
  pos: Vec2
  /** `C2 [14, 15]` — designator + BOM items of the body's parts, or just the designator. */
  label: string
  /** Text start point (SVG `text-anchor=start`, vertical centre). */
  labelPos: Vec2
}

export function bodyLabel(name: string, items: number[]): string {
  return items.length ? `${name} [${items.join(', ')}]` : name
}

export interface FbSegment {
  id: Id; a: Vec2; b: Vec2; wireIds: Id[]
  colour?: string; stripes?: string[]; bundle: boolean; gauge?: string
  /**
   * EFFECTIVE segment length in mm — what the label shows: the typed
   * `specifiedLengthMm` when set, else the drawn distance (`drawnLengthMm`).
   * Null if untyped and either node is unresolved.
   */
  lengthMm: number | null
  /** Distance between the two resolved node ANCHORS, i.e. exactly the `a`→`b` line (B1). */
  drawnLengthMm: number | null
  /** The typed manufacturing length, when the segment carries one. */
  specifiedLengthMm?: number
  /** Typed length no longer matches the drawing (see `segmentLengthBroken`). */
  broken: boolean
  /** A sleeve covers this segment, so its callout already gives the length. */
  sleeved?: boolean
}
export interface FbTreatment {
  kind: 'sleeving' | 'twist'
  points: Vec2[]
  /** The span's segments: `points[i]` → `points[i + 1]` runs along `segmentIds[i]`. */
  segmentIds: Id[]
  layLengthMm?: number
  /**
   * Sleeving only: one callout per cut piece (per segment), e.g.
   * `SL1.2 PVC tube 5mm BK 160 mm [7]` (piece ref, what it is, cut length, BOM item), each in the
   * text box it is drawn in — model mm, top-left origin — beside its own
   * segment. The board planner keeps blocks off those boxes.
   */
  callouts?: { text: string; rect: { x: number; y: number; w: number; h: number } }[]
  /** Sleeving only: its colour (an IEC code such as `BK`, or `#hex`); absent = the default blue band. */
  color?: string
}
export interface FbLabel { id: Id; kind: LabelKind; text: string; pos: Vec2; leader?: Vec2; bead?: Vec2 }

/** What a formboard text belongs to. */
export type FbTextKind = 'body' | 'length' | 'sleeve' | 'twist' | 'label'

/** An axis-aligned box in model mm, top-left origin. */
export interface FbRect { x: number; y: number; w: number; h: number }

/**
 * One piece of text on the formboard, positioned ONCE here so the canvas and
 * the print draw it in the same place. `box` is where it is drawn (with the
 * user's `drawing.blocks.textOffsets` entry applied), `autoBox` where the
 * auto-placement puts it; a drag stores `box − autoBox` as the offset.
 */
export interface FbText {
  /** Key in `drawing.blocks.textOffsets` (see `textKey`). */
  key: string
  kind: FbTextKind
  text: string
  box: FbRect
  autoBox: FbRect
  /** How the text is set in its box: `start` = left edge, `middle` = centred. */
  align: 'start' | 'middle'
  /** Baseline, in mm below `box.y`. */
  baseline: number
  fontMm: number
  bold?: boolean
  /** Fill colour; absent = the default (black). */
  fill?: string
  /**
   * The point the text belongs to, set when the text has been moved more than
   * `TEXT_LEADER_MIN_MM` away from its auto position: a thin leader is drawn
   * from the box to it so a far-moved text still reads as belonging there.
   */
  leader?: Vec2
  /** A FREE label's text: dragging it moves `Label.pos`, not an offset. */
  freeLabelId?: Id
}

/** The `drawing.blocks.textOffsets` key of each formboard text. */
/**
 * How a twist is described on the drawing and in the BOM, in the words a
 * harness maker orders by: pitch (one full turn) and twists per metre, never
 * the bare "lay", which suppliers read as nothing.
 */
export function twistDescription(wireNames: string[], pitchMm?: number): string {
  // Which wires, by cut-list ref and colour: on a bundle the band alone does not
  // say which of its wires are twisted, and two pairs would be indistinguishable.
  const who = wireNames.length ? `${wireNames.join(' + ')} ` : ''
  const what = `${who}${wireNames.length === 2 ? 'twisted pair' : 'twisted'}`
  if (pitchMm == null || !(pitchMm > 0)) return what
  const perM = Math.round(1000 / pitchMm)
  return `${what}, pitch ${Number(pitchMm.toFixed(2))} mm (${perM} twists/m)`
}

/** A twist's wires as the cut list names them, with colour: `W1 WH`, `W5 GN/YE`. */
export function twistWireNames(doc: HarnessDocument, wireIds: Id[], refs: Map<Id, string> = wireRefIndex(doc)): string[] {
  return wireIds.map((id) => {
    const w = doc.wires.find((x) => x.id === id)
    const ref = refs.get(id) ?? '?'
    if (!w) return ref
    const colour = [w.color.base, ...(w.color.stripes ?? [])].filter(Boolean).join('/')
    return colour ? `${ref} ${colour}` : ref
  })
}

export const textKey = {
  body: (bodyId: Id): string => `body:${bodyId}`,
  length: (segmentId: Id): string => `len:${segmentId}`,
  bundleLength: (segmentId: Id): string => `blen:${segmentId}`,
  sleeve: (sleevingId: Id, piece: number): string => `sleeve:${sleevingId}:${piece}`,
  twist: (twistId: Id): string => `twist:${twistId}`,
  label: (labelId: Id): string => `label:${labelId}`
}

/** A text moved further than this (mm) from its auto position gets a leader to its owner. */
export const TEXT_LEADER_MIN_MM = 6

/** Baseline of a `MIN_FONT` text below the top of its box (the sleeve-callout convention). */
const SMALL_BASELINE = MIN_FONT * 1.05
/** Height of a `MIN_FONT` text box. */
const SMALL_BOX_H = MIN_FONT * 1.4

/** The point of a polyline nearest to `p`. */
export function nearestOnPolyline(points: Vec2[], p: Vec2): Vec2 | null {
  let best: Vec2 | null = null
  let bestD = Infinity
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1]
    const dx = b.x - a.x, dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0
    const q = { x: a.x + dx * t, y: a.y + dy * t }
    const d = Math.hypot(q.x - p.x, q.y - p.y)
    if (d < bestD) { bestD = d; best = q }
  }
  return best ?? points[0] ?? null
}

/** The point of `box` nearest to `p` — where a leader from the box to `p` starts. */
export function nearestOnRect(box: FbRect, p: Vec2): Vec2 {
  return {
    x: Math.max(box.x, Math.min(p.x, box.x + box.w)),
    y: Math.max(box.y, Math.min(p.y, box.y + box.h))
  }
}

export interface FbLayout {
  bodies: FbBody[]; segments: FbSegment[]
  branchPoints: { id: Id; pos: Vec2 }[]
  treatments: FbTreatment[]; labels: FbLabel[]
  /** Every text on the board — the one list print and canvas both draw. */
  texts: FbText[]
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
}

/**
 * Build a combined gauge + length label string for a wire or segment run.
 *
 * Rules:
 *   - both gauge and lengthMm present → `"${gauge} · ${Math.round(lengthMm)} mm"`
 *   - only gauge                      → `gauge`
 *   - only lengthMm                   → `"${Math.round(lengthMm)} mm"`
 *   - neither                         → `""`
 *
 * `null` and `undefined` are treated identically (absent). A `lengthMm` of 0
 * is considered present and will render as `"0 mm"`.
 */
/**
 * A formboard limb's label: the length alone, `"${Math.round(lengthMm)} mm"`,
 * or `""` when unknown. The formboard never prints the wire size beside it
 * (user decision 2026-10-27); bundles print their wire count instead.
 */
export function lengthLabel(lengthMm?: number | null): string {
  return runLabel(null, lengthMm)
}

/** The text on a run: a bundle's wire count, else the single wire's length. */
export function segmentRunText(seg: FbSegment): string {
  return seg.bundle ? String(seg.wireIds.length) : lengthLabel(seg.lengthMm)
}

export function runLabel(gauge?: string | null, lengthMm?: number | null): string {
  const hasGauge = gauge != null && gauge !== ''
  const hasLength = lengthMm != null
  if (hasGauge && hasLength) return `${gauge} · ${Math.round(lengthMm)} mm`
  if (hasGauge) return gauge
  if (hasLength) return `${Math.round(lengthMm)} mm`
  return ''
}

/** Clearance from a sleeve's run to its callout text (mm): half the 4 mm band plus a gap. */
export const SLEEVE_CALLOUT_GAP = 3.5

/**
 * Where a sleeve's callout goes: beside the run a quarter of the way along it —
 * clear of the run's length label at the midpoint — on the side facing down, or
 * right on a run steeper than 45°. The box is pushed out along that normal until
 * its nearest edge is `SLEEVE_CALLOUT_GAP` (+ `extra`) from the run, so it never
 * sits on it. `extra` stacks a second sleeve's callout beyond the first's.
 */
export function sleeveCalloutRect(
  points: Vec2[],
  text: string,
  extra = 0
): { x: number; y: number; w: number; h: number } {
  const w = estTextWidthMm(text, MIN_FONT)
  const h = MIN_FONT * 1.4
  const pieces = points.slice(1).map((b, i) => ({ a: points[i], b, len: Math.hypot(b.x - points[i].x, b.y - points[i].y) }))
  const total = pieces.reduce((s, q) => s + q.len, 0)
  let at = total / 4
  let piece = pieces[pieces.length - 1]
  for (const q of pieces) {
    if (at <= q.len) {
      piece = q
      break
    }
    at -= q.len
  }
  const len = piece?.len || 1
  const d = piece ? { x: (piece.b.x - piece.a.x) / len, y: (piece.b.y - piece.a.y) / len } : { x: 1, y: 0 }
  const f = piece ? Math.min(1, at / len) : 0
  const p = piece ? { x: piece.a.x + (piece.b.x - piece.a.x) * f, y: piece.a.y + (piece.b.y - piece.a.y) * f } : points[0]
  let n = { x: -d.y, y: d.x }
  const steep = Math.abs(n.x) > Math.abs(n.y)
  if ((steep && n.x < 0) || (!steep && n.y < 0)) n = { x: -n.x, y: -n.y }
  // Distance from the box centre to its edge along n (the box's support in that direction).
  const reach = SLEEVE_CALLOUT_GAP + extra + (Math.abs(n.x) * w) / 2 + (Math.abs(n.y) * h) / 2
  return { x: p.x + n.x * reach - w / 2, y: p.y + n.y * reach - h / 2, w, h }
}

export function computeFormboard(
  doc: HarnessDocument,
  bom: BomLine[] = computeBom(doc)
): FbLayout {
  const offsets = doc.drawing.blocks?.textOffsets ?? {}
  const texts: FbText[] = []
  /** Push a text at `autoBox` shifted by its stored offset; returns the offset applied. */
  const pushText = (
    t: Omit<FbText, 'box' | 'autoBox' | 'leader'>,
    autoBox: FbRect,
    owner: (box: FbRect) => Vec2 | null
  ): Vec2 => {
    const stored = t.freeLabelId ? undefined : offsets[t.key]
    const off = stored ?? { x: 0, y: 0 }
    const box = { ...autoBox, x: autoBox.x + off.x, y: autoBox.y + off.y }
    const text: FbText = { ...t, box, autoBox }
    if (Math.hypot(off.x, off.y) > TEXT_LEADER_MIN_MM) {
      const p = owner(box)
      if (p) text.leader = p
    }
    texts.push(text)
    return off
  }
  const centre = (r: FbRect): Vec2 => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

  const bodies: FbBody[] = []
  const pushBody = (id: Id, kind: FbBody['kind'], name: string): void => {
    const pos = placementPos(doc, id)
    if (!pos) return
    const label = bodyLabel(name, bomItemsForParts(bom, bodyPartNumbers(doc, id)))
    const auto = { x: pos.x + BODY_LABEL_OFFSET.x, y: pos.y + BODY_LABEL_OFFSET.y }
    const off = pushText(
      { key: textKey.body(id), kind: 'body', text: label, align: 'start', baseline: LABEL_FONT * 0.85, fontMm: LABEL_FONT, bold: true },
      { x: auto.x, y: auto.y - LABEL_FONT / 2, w: estTextWidthMm(label, LABEL_FONT), h: LABEL_FONT },
      () => pos
    )
    bodies.push({ id, kind, pos, label, labelPos: { x: auto.x + off.x, y: auto.y + off.y } })
  }
  for (const c of doc.connectors) pushBody(c.id, 'connector', c.designator)
  for (const ft of doc.freeTerminals) {
    pushBody(ft.id, 'terminal', ft.landsOn ? `${ft.designator} ${ft.landsOn}` : ft.designator)
  }
  for (const sp of doc.splices) pushBody(sp.id, 'splice', sp.designator)

  const branchPoints = doc.branchPoints.map((b) => ({ id: b.id, pos: b.pos }))
  const branchPos = new Map(branchPoints.map((b) => [b.id, b.pos]))

  // The drawn anchor MUST be the same point geometry.ts measures to, or the 1:1
  // print disagrees with its own length labels — so a body node resolves to its
  // placement dot, exactly as `resolveNodePos` does.
  const anchorOf = (node: RouteNode): Vec2 | null =>
    node.type === 'branch' ? branchPos.get(node.branchId) ?? null : placementPos(doc, node.refId)

  // segment -> routed wireIds
  const segWires = new Map<Id, Id[]>()
  for (const r of doc.wireRoutes)
    for (const sid of r.path) {
      const arr = segWires.get(sid) ?? []
      if (!arr.includes(r.wireId)) arr.push(r.wireId)
      segWires.set(sid, arr)
    }

  const segments: FbSegment[] = []
  /** Auto boxes of the texts under a run's midpoint: bundle lengths, then twists. */
  const underRun: FbRect[] = []
  for (const seg of doc.segments) {
    const a = anchorOf(seg.from)
    const b = anchorOf(seg.to)
    if (!a || !b) continue
    const wireIds = segWires.get(seg.id) ?? []
    const seg2: FbSegment = { id: seg.id, a, b, wireIds, bundle: wireIds.length >= 2,
      lengthMm: effectiveSegmentLengthMm(doc, seg.id), drawnLengthMm: segmentLengthMm(doc, seg.id),
      broken: segmentLengthBroken(doc, seg.id)
    }
    if (doc.sleeving.some((s) => s.span.segmentIds.includes(seg.id))) seg2.sleeved = true
    if (seg.specifiedLengthMm != null) seg2.specifiedLengthMm = seg.specifiedLengthMm
    if (wireIds.length === 1) {
      const w = doc.wires.find((x) => x.id === wireIds[0])
      if (w) {
        seg2.colour = w.color.base
        seg2.stripes = w.color.stripes
        seg2.gauge = `${w.gauge.value} ${w.gauge.unit}`
      }
    }
    segments.push(seg2)
    // The run's text (`segmentRunText`), centred
    // over the midpoint, baseline 1.5 mm (bundle) / 1 mm (wire) above it.
    const runText = segmentRunText(seg2)
    if (runText) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const w = estTextWidthMm(runText, MIN_FONT)
      const baselineY = mid.y - (seg2.bundle ? 1.5 : 1)
      pushText(
        {
          key: textKey.length(seg.id), kind: 'length', text: runText, align: 'middle',
          baseline: SMALL_BASELINE, fontMm: MIN_FONT,
          ...(!seg2.bundle && seg2.broken ? { fill: '#d32f2f' } : {})
        },
        { x: mid.x - w / 2, y: baselineY - SMALL_BASELINE, w, h: SMALL_BOX_H },
        (box) => nearestOnPolyline([a, b], centre(box))
      )
    }
    // A bundle with no sleeve callout to give its length gets it as a text of
    // its own, under the midpoint.
    const bundleLength = seg2.bundle && !seg2.sleeved ? lengthLabel(seg2.lengthMm) : ''
    if (bundleLength) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const w = estTextWidthMm(bundleLength, MIN_FONT)
      const rect = { x: mid.x - w / 2, y: mid.y + 1.5, w, h: SMALL_BOX_H }
      pushText(
        {
          key: textKey.bundleLength(seg.id), kind: 'length', text: bundleLength, align: 'middle',
          baseline: SMALL_BASELINE, fontMm: MIN_FONT,
          ...(seg2.broken ? { fill: '#d32f2f' } : {})
        },
        rect,
        (box) => nearestOnPolyline([a, b], centre(box))
      )
      underRun.push(rect)
    }
  }

  // treatments: orientation-aware polyline along the span's segments
  const segById = new Map(doc.segments.map((s) => [s.id, s]))
  const spanPoints = (span: Span): Vec2[] | null => {
    const segs = span.segmentIds.map((id) => segById.get(id))
    if (segs.some((s) => !s)) return null
    const pts: Vec2[] = []
    let prevExitKey: string | null = null
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!
      const fromKey = routeNodeKey(s.from), toKey = routeNodeKey(s.to)
      const fromPos = anchorOf(s.from), toPos = anchorOf(s.to)
      if (!fromPos || !toPos) return null
      let startPos: Vec2, endPos: Vec2, endKey: string
      if (prevExitKey === null) {
        // first segment: orient toward the shared node with seg[1] if present
        const next = segs[i + 1]
        const sharedWithNext = next
          ? [routeNodeKey(next.from), routeNodeKey(next.to)]
          : []
        if (sharedWithNext.includes(toKey)) { startPos = fromPos; endPos = toPos; endKey = toKey }
        else if (sharedWithNext.includes(fromKey)) { startPos = toPos; endPos = fromPos; endKey = fromKey }
        else { startPos = fromPos; endPos = toPos; endKey = toKey }
        const sf = i === 0 ? span.startFraction ?? 0 : 0
        pts.push(lerp(startPos, endPos, sf))
      } else {
        if (fromKey === prevExitKey) { startPos = fromPos; endPos = toPos; endKey = toKey }
        else { startPos = toPos; endPos = fromPos; endKey = fromKey }
      }
      if (i === segs.length - 1) pts.push(lerp(startPos, endPos, span.endFraction ?? 1))
      else pts.push(endPos)
      prevExitKey = endKey
    }
    return pts
  }
  const treatments: FbTreatment[] = []
  const callouts: FbRect[] = []
  const overlaps = (a: FbRect, b: FbRect): boolean =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const pieces = sleevePieces(doc)
  for (const s of doc.sleeving) {
    const p = spanPoints(s.span)
    if (!p) continue
    // `spanPoints` gives one point per segment end, so piece j runs p[j] → p[j + 1].
    const own = pieces.filter((q) => q.sleeve.id === s.id)
    const pieceCallouts = own.map((q) => {
      const item = bomItemForPiece(bom, q.ref)
      // The BOM line is the part's total metres, so the piece's cut length is printed here.
      const cut = q.lengthMm != null ? ` ${Math.round(q.lengthMm)} mm` : ''
      const text = `${q.ref} ${describeSleeving(s)}${cut}${item !== undefined ? ` [${item}]` : ''}`
      const run = p.slice(q.index, q.index + 2)
      // Two sleeves on one run would print their callouts on top of each other: stack them outward.
      let rect = sleeveCalloutRect(run, text)
      for (let k = 1; k <= 8 && callouts.some((c) => overlaps(c, rect)); k++) {
        rect = sleeveCalloutRect(run, text, k * (MIN_FONT * 1.4 + 0.5))
      }
      callouts.push(rect)
      const off = pushText(
        { key: textKey.sleeve(s.id, q.index), kind: 'sleeve', text, align: 'start', baseline: SMALL_BASELINE, fontMm: MIN_FONT, fill: '#333' },
        rect,
        (box) => nearestOnPolyline(run, centre(box))
      )
      return { text, rect: { ...rect, x: rect.x + off.x, y: rect.y + off.y } }
    })
    treatments.push({ kind: 'sleeving', points: p, segmentIds: s.span.segmentIds, callouts: pieceCallouts, ...(s.color ? { color: s.color } : {}) })
  }
  for (const t of doc.twists) {
    const p = spanPoints(t.span)
    if (!p) continue
    treatments.push({ kind: 'twist', points: p, segmentIds: t.span.segmentIds, layLengthMm: t.layLengthMm })
    if (t.layLengthMm != null) {
      // Centred over the span's two ends, BELOW the run: above it, at the
      // midpoint, sits the bundle's wire count, and the two printed over each other.
      const a = p[0], b = p[p.length - 1]
      const text = twistDescription(twistWireNames(doc, t.wireIds), t.layLengthMm)
      const w = estTextWidthMm(text, MIN_FONT)
      // Below the bundle's length too, and below another twist of the same run.
      const rect = { x: (a.x + b.x) / 2 - w / 2, y: (a.y + b.y) / 2 + 2, w, h: SMALL_BOX_H }
      for (let hit; (hit = underRun.find((u) => overlaps(u, rect))); ) rect.y = hit.y + hit.h
      underRun.push(rect)
      pushText(
        { key: textKey.twist(t.id), kind: 'twist', text, align: 'middle', baseline: SMALL_BASELINE, fontMm: MIN_FONT, fill: '#9a6500' },
        rect,
        (box) => nearestOnPolyline(p, centre(box))
      )
    }
  }

  // labels — an anchored label rides a segment: a bead ON the wire (`bead`, at
  // lerp of the segment's two anchor points) with the text offset by LABEL_OFFSET
  // and a leader between them. Unanchored / branchPoint labels keep their free
  // `pos` (+ optional leader to the target, drawn only in the SVG today).
  // A label's text is set start-anchored with its baseline on `pos`. An anchored
  // label already has a leader to its bead, so it never gets a second one; a free
  // label moves through `Label.pos` itself, never an offset.
  const pushLabelText = (l: HarnessDocument['labels'][number], at: Vec2, free: boolean): Vec2 => {
    const text = labelDisplayText(l.kind, l.text)
    return pushText(
      {
        key: textKey.label(l.id), kind: 'label', text, align: 'start', baseline: SMALL_BASELINE, fontMm: MIN_FONT, fill: '#222',
        ...(free ? { freeLabelId: l.id } : {})
      },
      { x: at.x, y: at.y - SMALL_BASELINE, w: estTextWidthMm(text, MIN_FONT), h: SMALL_BOX_H },
      () => null
    )
  }
  const labels: FbLabel[] = doc.labels.map((l) => {
    if (l.anchor) {
      const s = segById.get(l.anchor.segmentId)
      const a = s ? anchorOf(s.from) : null
      const b = s ? anchorOf(s.to) : null
      if (a && b) {
        const bead = lerp(a, b, l.anchor.fraction)
        const auto = { x: bead.x + LABEL_OFFSET.x, y: bead.y + LABEL_OFFSET.y }
        const off = pushLabelText(l, auto, false)
        const pos = { x: auto.x + off.x, y: auto.y + off.y }
        return { id: l.id, kind: l.kind, text: l.text, pos, leader: bead, bead }
      }
    }
    let leader: Vec2 | undefined
    if (l.leader) {
      if (l.target.type === 'branchPoint') leader = branchPos.get(l.target.branchId) ?? undefined
      else if (l.target.type === 'branch') {
        const s = segById.get(l.target.segmentId)
        if (s) { const a = anchorOf(s.from), b = anchorOf(s.to); if (a && b) leader = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
      } else if (l.target.type === 'wire') {
        const wireTarget = l.target
        const r = doc.wireRoutes.find((x) => x.wireId === wireTarget.wireId)
        const s = r && segById.get(r.path[0]); const a = s && anchorOf(s.from), b = s && anchorOf(s.to)
        if (a && b) leader = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      }
    }
    pushLabelText(l, l.pos, true)
    return { id: l.id, kind: l.kind, text: l.text, pos: l.pos, leader }
  })

  // bbox
  const xs: number[] = [], ys: number[] = []
  for (const b of bodies) {
    xs.push(b.pos.x - BODY_DOT_R, b.pos.x + BODY_DOT_R, b.labelPos.x + estTextWidthMm(b.label, LABEL_FONT))
    ys.push(b.pos.y - BODY_DOT_R, b.pos.y + BODY_DOT_R, b.labelPos.y - LABEL_FONT / 2, b.labelPos.y + LABEL_FONT / 2)
  }
  for (const b of branchPoints) { xs.push(b.pos.x); ys.push(b.pos.y) }
  for (const s of segments) { xs.push(s.a.x, s.b.x); ys.push(s.a.y, s.b.y) }
  for (const l of labels) { xs.push(l.pos.x); ys.push(l.pos.y) }
  // A text the user moved can sit outside everything else: keep it in the box.
  for (const t of texts) {
    if (t.box.x === t.autoBox.x && t.box.y === t.autoBox.y) continue
    xs.push(t.box.x, t.box.x + t.box.w)
    ys.push(t.box.y, t.box.y + t.box.h)
  }
  const bbox = xs.length
    ? { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
    : { minX: 0, minY: 0, maxX: 100, maxY: 60 }

  return { bodies, segments, branchPoints, treatments, labels, texts, bbox }
}

function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}
