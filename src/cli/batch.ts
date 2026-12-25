import type { Endpoint, Gauge, HarnessDocument, Id, PartRef, Vec2, WireColor } from '@shared/model/schema'
import { allDesignators } from '@shared/model/designators'
import { natCompare } from '@shared/model/anchors'
import { sameEndpoint } from '@shared/model/endpoints'
import { isSpanContiguous, twistSpanSegments } from '@shared/model/treatments'
import { isCircuit } from '@shared/model/circuitLayout'
import {
  ownerName,
  planDrawingType,
  planPlace,
  planRail,
  planSheet,
  planUnplace,
  type CircuitEdit
} from '@shared/circuit/edit'
import { generateBlocked, planGenerate } from '@shared/circuit/generate'
import { resolveUnits, unitName, type CircuitUnits } from '@shared/circuit/units'
import { effectivePlacements } from '@shared/circuit/wires'
import { refOf, type LibraryPart, type PartKind } from '@shared/parts/librarySchema'
import { useHarnessStore } from '../renderer/src/store'
import type { LibraryContext } from './libraryContext'
import { incompleteReasons } from './rails'
import { endpointOf, parseEndRef, parseUnitRef, resolveEndRef, spliceNamed } from './refs'
import { arrangeSchematic } from './arrange'
import type { Op, OpName, WireRef } from './ops'

/**
 * Run an ops batch through the store singleton on whatever document it holds,
 * in order, stopping at the first refusal (errors prefixed `op #N (name): `).
 * Bodies the batch placed get first schematic positions (`arrangeSchematic`).
 *
 * Fs-free on purpose: the CLI (`applyOps`) and the app's MCP tools both run it.
 * It does NOT undo a refused batch — the store is left half-applied and the
 * caller restores it (the CLI resets to an empty document, the app restores
 * its snapshot through `batchEdit`).
 *
 * Rails (spec "Guard rails"): every part number an op names must be a complete
 * library record of the expected kind; every end reference must resolve to an
 * existing endpoint BEFORE the store is called; an existing connector an op
 * wires to or edits must carry a complete housing record whose cavity
 * positions equal the connector's (as sets); a wire part fixes the gauge.
 */
export function runOps(
  ops: Op[],
  lib: LibraryContext,
  opts: { placeAt?: Vec2 } = {}
): { ok: true; summary: string[]; placed: Id[] } | { ok: false; errors: string[] } {
  const run = new Batch(lib, opts.placeAt ?? { x: 0, y: 0 })
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    let errors: string[]
    try {
      errors = run.apply(op)
    } catch (e) {
      errors = [`internal error: ${(e as Error).message}`]
    }
    if (errors.length) return { ok: false, errors: errors.map((e) => `op #${i + 1} (${op.op}): ${e}`) }
  }
  const moves = arrangeSchematic(S().doc, run.placed)
  if (moves.length) S().commitNodePositions(moves, 'schematic')
  // A layout nobody sees: neither `show` nor the export has it while the type is formboard.
  if (!isCircuit(S().doc) && ops.some((o) => LAYOUT_OPS.includes(o.op)) && !ops.some((o) => o.op === 'drawing-type'))
    run.summary.push(
      "note: the drawing type is formboard, so the schematic is not shown or printed; the operation drawing-type with type 'circuit' changes that"
    )
  return { ok: true, summary: run.summary, placed: run.placed }
}

const S = () => useHarnessStore.getState()

/** The ops that change `doc.circuit`. */
const LAYOUT_OPS: readonly OpName[] = ['rail', 'circuit-generate', 'circuit-place', 'circuit-unplace', 'circuit-sheet']

const PLACE_KIND: Record<Extract<Op, { op: 'place' }>['kind'], PartKind> = {
  connector: 'connector',
  terminal: 'terminal',
  splice: 'splice'
}

const fmtGauge = (g: Gauge): string => `${g.value} ${g.unit}`

/** `"GN"` or `"GN/YE"` (base + stripes). A token is a colour code or a hex value. */
export function parseColor(s: string): WireColor | { error: string } {
  const toks = s.split('/')
  if (toks.some((t) => !/^#?[A-Za-z0-9]+$/.test(t))) return { error: `colour '${s}' is not BASE or BASE/STRIPE (e.g. GN, GN/YE)` }
  const [base, ...stripes] = toks
  return stripes.length ? { base, stripes } : { base }
}

type Resolved<T> = { ok: T } | { errors: string[] }

const fmtColor = (c: WireColor): string => [c.base, ...(c.stripes ?? [])].join('/')
const sameCode = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase()

/**
 * Rail: a colour-specific wire record (`wire.color` set — its part number names one colour) fixes the
 * colour. A record colour without stripes fixes the base; one with stripes must match exactly. A
 * record without `wire.color` is a TYPE record and the colour stays free (spec decision 9).
 */
export function colorRail(part: LibraryPart, color: WireColor): string | null {
  const recText = part.wire?.color
  if (!recText) return null
  const rec = parseColor(recText)
  const recC: WireColor = 'error' in rec ? { base: recText } : rec
  const recStripes = recC.stripes ?? []
  const ok = recStripes.length
    ? sameCode(recC.base, color.base) &&
      recStripes.length === (color.stripes ?? []).length &&
      recStripes.every((s, i) => sameCode(s, color.stripes![i]))
    : sameCode(recC.base, color.base)
  return ok ? null : `${part.partNumber} is the ${recText} wire; colour ${fmtColor(color)} was asked for`
}

class Batch {
  readonly placed: Id[] = []
  readonly summary: string[] = []
  /** `placeAt`: where new bodies land on the formboard (the store cascades repeats). */
  constructor(
    private lib: LibraryContext,
    private placeAt: Vec2
  ) {}

  apply(op: Op): string[] {
    switch (op.op) {
      case 'place':
        return this.place(op)
      case 'wire':
        return this.wire(op)
      case 'cable':
        return this.cable(op)
      case 'cavity':
        return this.cavity(op)
      case 'accessory':
        return this.accessory(op)
      case 'set-wire':
        return this.setWire(op)
      case 'unwire':
        return this.unwire(op)
      case 'remove':
        return this.remove(op)
      case 'twist':
        return this.twist(op)
      case 'untwist':
        return this.untwist(op)
      case 'drawing-type':
        return this.circuit((d) => planDrawingType(d, op.type))
      case 'rail':
        return this.rail(op)
      case 'circuit-generate':
        return this.circuitGenerate()
      case 'circuit-place':
        return this.circuitPlace(op)
      case 'circuit-unplace':
        return this.circuitUnplace(op)
      case 'circuit-sheet':
        return this.circuitSheet(op)
      default:
        return [`unknown op '${(op as { op: string }).op}'`]
    }
  }

  // ── rails ──────────────────────────────────────────────────────────────

  /** A complete library record of `kind`, or the reasons it isn't. */
  private part(pn: string, kind: PartKind): Resolved<LibraryPart> {
    const why = incompleteReasons(pn, this.lib, kind)
    if (why.length) return { errors: why }
    return { ok: this.lib.catalog.part(pn)! }
  }

  /**
   * Rail 2 for an EXISTING connector an op touches (decision 12): its housing
   * record must be complete and its cavity positions must equal the record's.
   * Bodies placed by this batch pass trivially — they were instantiated from
   * that very record.
   */
  private connectorRail(doc: HarnessDocument, connectorId: Id): string[] {
    const c = doc.connectors.find((x) => x.id === connectorId)!
    const pn = c.housing?.partNumber
    if (!pn) return [`${c.designator}: connector has no housing part number`]
    const why = incompleteReasons(pn, this.lib, 'connector')
    if (why.length) return why.map((w) => `${c.designator}: housing ${w}`)
    const rec = (this.lib.catalog.part(pn)!.connector?.cavities ?? []).map((x) => x.position)
    const have = c.cavities.map((x) => x.position)
    // Sorted lists, not sets: a hand-built duplicate position ("1, 1, 2") is a mismatch too.
    const a = [...have].sort(natCompare)
    const b = [...rec].sort(natCompare)
    if (a.length === b.length && a.every((p, i) => p === b[i])) return []
    const show = (xs: string[]) => `[${xs.join(', ')}]`
    return [`${c.designator}: cavities ${show(a)} do not match library record ${pn} ${show(b)}`]
  }

  /** Resolve end references, then rail-check every existing connector they land on. */
  private ends(refs: string[], checkConnectors = true): Resolved<Endpoint[]> {
    const doc = S().doc
    const errors: string[] = []
    const eps: Endpoint[] = []
    for (const r of refs) {
      const ep = endpointOf(doc, r)
      if ('error' in ep) errors.push(ep.error)
      else eps.push(ep)
    }
    if (errors.length) return { errors }
    if (checkConnectors) {
      const touched = new Set<Id>()
      for (const [i, ep] of eps.entries()) errors.push(...this.endRail(doc, ep, refs[i], touched))
      for (const id of touched) errors.push(...this.connectorRail(doc, id))
      if (errors.length) return { errors: [...new Set(errors)] }
    }
    return { ok: eps }
  }

  /**
   * Rails on one end an op wires to (decision 12: what the op touches): a cavity
   * must be `populated` and any pin/seal it carries must be a complete record (a
   * populated cavity with no pin is left to DRC — records may omit default
   * pins); a splice / free terminal must carry a complete part. Collects the
   * cavity's connector into `touched` for `connectorRail`.
   */
  private endRail(doc: HarnessDocument, ep: Endpoint, ref: string, touched: Set<Id>): string[] {
    const out: string[] = []
    const need = (pn: string, kind: PartKind, what: string) => {
      for (const w of incompleteReasons(pn, this.lib, kind)) out.push(`${what} ${w}`)
    }
    if (ep.type === 'cavity') {
      const c = doc.connectors.find((x) => x.cavities.some((cv) => cv.id === ep.cavityId))!
      const cv = c.cavities.find((x) => x.id === ep.cavityId)!
      touched.add(c.id)
      const at = `${c.designator}:${cv.position}`
      if (cv.status !== 'populated') out.push(`${at} is ${cv.status}; a wire cannot land in it`)
      if (cv.pin?.partNumber) need(cv.pin.partNumber, 'pin', `${at}: pin`)
      if (cv.seal?.partNumber) need(cv.seal.partNumber, 'seal', `${at}: seal`)
    } else if (ep.type === 'shield') {
      // The cable this wire lands on is touched too: its record must be complete (decision 12).
      const cab = doc.cables.find((x) => x.id === ep.cableId)!
      const pn = cab.part?.partNumber
      if (!pn) out.push(`${ref}: cable ${cab.name} has no part — complete it with a library cable record before wiring to its shield`)
      else need(pn, 'cable', `${ref}: cable`)
    } else if (ep.type === 'splice' || ep.type === 'freeTerminal') {
      const body =
        ep.type === 'splice'
          ? doc.splices.find((x) => x.id === ep.spliceId)!
          : doc.freeTerminals.find((x) => x.id === ep.terminalId)!
      const kind: PartKind = ep.type === 'splice' ? 'splice' : 'terminal'
      const pn = body.part?.partNumber
      if (!pn) out.push(`${ref} has no part — complete it with a library ${kind} record before wiring to it`)
      else need(pn, kind, `${ref}: part`)
    }
    return out
  }

  /** The one wire between two ends (either direction); zero or several is refused. */
  private oneWire(
    from: string,
    to: string,
    checkConnectors: boolean,
    // A core's colour/gauge/part come from the cable record; editing one wire would contradict it.
    onCore: (what: string, cable: string) => string = (what, cable) =>
      `the wire ${from} → ${to} is ${what} of cable ${cable}; edit the cable (remove ${cable} and add it again)`
  ): Resolved<Id> {
    const r = this.ends([from, to], checkConnectors)
    if ('errors' in r) return r
    const [a, b] = r.ok
    const hits = S().doc.wires.filter(
      (w) =>
        (sameEndpoint(w.ends[0], a) && sameEndpoint(w.ends[1], b)) ||
        (sameEndpoint(w.ends[0], b) && sameEndpoint(w.ends[1], a))
    )
    if (hits.length === 0) return { errors: [`no wire between ${from} and ${to}`] }
    if (hits.length > 1) return { errors: [`${hits.length} wires between ${from} and ${to}; cannot tell which one is meant`] }
    const w = hits[0]
    const cable = S().doc.cables.find((c) => c.id === w.cableId || c.shield?.drainWireId === w.id)
    if (cable) {
      const what = cable.shield?.drainWireId === w.id ? 'the drain' : `core ${w.coreName ?? '?'}`
      return { errors: [onCore(what, cable.name)] }
    }
    return { ok: w.id }
  }

  // ── ops ────────────────────────────────────────────────────────────────

  private place(op: Extract<Op, { op: 'place' }>): string[] {
    const p = this.part(op.partNumber, PLACE_KIND[op.kind])
    if ('errors' in p) return p.errors
    const doc = S().doc
    let designator: string | undefined
    if (op.designator !== undefined) {
      designator = op.designator.trim()
      if (designator.includes(':')) return [`designator '${designator}' may not contain ':'`]
      if (allDesignators(doc).includes(designator)) return [`designator '${designator}' is already taken`]
    }
    if (op.landsOn !== undefined && op.kind !== 'terminal') return [`landsOn is only for a terminal`]
    const origin = this.placeAt
    const id =
      op.kind === 'connector'
        ? S().addConnectorFromPart(origin, p.ok, (pn) => this.lib.catalog.part(pn))
        : op.kind === 'terminal'
          ? S().addFreeTerminalFromPart(origin, p.ok)
          : S().addSpliceFromPart(origin, p.ok)
    if (designator !== undefined || op.landsOn !== undefined) {
      const landsOn = op.landsOn?.trim()
      S().applyEdit((d) => {
        const body = [...d.connectors, ...d.freeTerminals, ...d.splices].find((b) => b.id === id)!
        if (designator !== undefined) body.designator = designator
        if (landsOn) {
          const ft = d.freeTerminals.find((t) => t.id === id)
          if (ft) ft.landsOn = landsOn
        }
      })
    }
    this.placed.push(id)
    const body = [...S().doc.connectors, ...S().doc.freeTerminals, ...S().doc.splices].find((b) => b.id === id)!
    this.summary.push(`placed ${op.kind} ${body.designator} (${op.partNumber})`)
    return []
  }

  private wire(op: Extract<Op, { op: 'wire' }>): string[] {
    const r = this.ends([op.from, op.to])
    if ('errors' in r) return r.errors
    const [a, b] = r.ok
    if (sameEndpoint(a, b)) return [`from and to are the same end (${op.from})`]
    const p = this.part(op.partNumber, 'wire')
    if ('errors' in p) return p.errors
    const gauge = p.ok.wire!.gauge
    if (op.gauge && (op.gauge.value !== gauge.value || op.gauge.unit !== gauge.unit))
      return [`${op.partNumber} fixes the gauge at ${fmtGauge(gauge)}; ${fmtGauge(op.gauge)} was asked for`]
    const color = parseColor(op.color)
    if ('error' in color) return [color.error]
    const clash = colorRail(p.ok, color)
    if (clash) return [clash]
    const id = S().addWire(a, b)
    const spec = refOf(p.ok)
    S().applyEdit((d) => {
      const w = d.wires.find((x) => x.id === id)!
      w.gauge = { ...gauge }
      w.color = color
      w.spec = spec
    })
    this.summary.push(`wired ${op.from} → ${op.to} ${op.color} ${fmtGauge(gauge)} (${op.partNumber})`)
    return []
  }

  private cable(op: Extract<Op, { op: 'cable' }>): string[] {
    const p = this.part(op.partNumber, 'cable')
    if ('errors' in p) return p.errors
    const spec = p.ok.cable!
    const name = op.name.trim()
    if (name.includes(':')) return [`cable name '${name}' may not contain ':'`]
    if (S().doc.cables.some((c) => c.name === name)) return [`cable name '${name}' is already taken`]
    const known = spec.cores.map((c) => c.name)
    const errors: string[] = []
    const used = new Set<string>()
    for (const c of op.cores) {
      if (!known.includes(c.core)) errors.push(`${op.partNumber} has no core '${c.core}' (cores: ${known.join(', ')})`)
      else if (used.has(c.core)) errors.push(`core '${c.core}' is named twice`)
      used.add(c.core)
    }
    if (op.drain && !spec.shield) errors.push(`${op.partNumber} has no shield, so it has no drain`)
    // The store would fall back to an invented 0.5 mm² BK drain; the CLI takes it from the record only.
    else if (op.drain && !known.includes('drain'))
      errors.push(
        `${op.partNumber} has no 'drain' core — the drain's gauge and colour must come from the datasheet; add a core named 'drain'`
      )
    if (op.drain && used.has('drain')) errors.push(`core 'drain' is named alongside a drain`)
    if (errors.length) return errors
    const refs = op.cores.flatMap((c) => [c.from, c.to])
    if (op.drain) refs.push(op.drain.to)
    const r = this.ends(refs)
    if ('errors' in r) return r.errors
    const eps = r.ok
    const cores = op.cores.map((c, i) => ({ core: c.core, a: eps[2 * i], b: eps[2 * i + 1] }))
    for (const [i, c] of cores.entries()) {
      if (sameEndpoint(c.a, c.b)) return [`core '${c.core}': from and to are the same end (${op.cores[i].from})`]
    }
    const drain = op.drain ? { end: op.drain.end, to: eps[eps.length - 1] } : undefined
    const id = S().addCableFromPart(p.ok, name, cores, drain)
    if (id === null) return [`the store refused cable ${name} from ${op.partNumber}`]
    this.summary.push(
      `cable ${name} (${op.partNumber}): ${op.cores.map((c) => `${c.core} ${c.from} → ${c.to}`).join(', ')}` +
        (op.drain ? `, drain shield ${op.drain.end} → ${op.drain.to}` : '')
    )
    return []
  }

  private cavity(op: Extract<Op, { op: 'cavity' }>): string[] {
    const ref = parseEndRef(op.at)
    if ('error' in ref) return [ref.error]
    if (ref.kind !== 'cavity') return [`'${op.at}' is not a cavity (<designator>:<position>)`]
    const doc = S().doc
    const ep = resolveEndRef(doc, ref)
    if ('error' in ep) return [ep.error]
    if (ep.type !== 'cavity') return [`'${op.at}' is not a cavity`]
    const conn = doc.connectors.find((c) => c.cavities.some((cv) => cv.id === ep.cavityId))!
    const rail = this.connectorRail(doc, conn.id)
    if (rail.length) return rail
    if (op.status === 'populated') return this.populate(op, conn.id, ep.cavityId)
    const wired = doc.wires.filter((w) => w.ends.some((e) => sameEndpoint(e, ep))).length
    if (wired) return [`${op.at} has ${wired} wire(s); unwire before marking it ${op.status}`]
    let plug: LibraryPart | undefined
    if (op.status === 'plugged') {
      if (!op.plugPartNumber) return [`a plugged cavity needs plugPartNumber (the plug is a part)`]
      const p = this.part(op.plugPartNumber, 'plug')
      if ('errors' in p) return p.errors
      plug = p.ok
    } else if (op.plugPartNumber) return [`plugPartNumber is only for status 'plugged'`]
    const plugRef = plug ? refOf(plug) : undefined
    S().applyEdit((d) => {
      const cv = d.connectors.flatMap((c) => c.cavities).find((c) => c.id === ep.cavityId)!
      cv.status = op.status
      // No conductor lands here: no pin or wire seal to buy (the BOM counts them by cavity).
      delete cv.pin
      delete cv.seal
      if (plugRef) cv.plug = plugRef
      else delete cv.plug
    })
    this.summary.push(`cavity ${op.at} ${op.status}${op.plugPartNumber ? ` (${op.plugPartNumber})` : ''}`)
    return []
  }

  /**
   * `accessory` — SET how many of one loose part (cover, dust cap, boot) connector `at` carries:
   * `count` (default 1) entries of `partNumber`, replacing any it had; 0 removes them. Adding
   * needs a complete `accessory` record; removing does not (the record may be gone).
   */
  private accessory(op: Extract<Op, { op: 'accessory' }>): string[] {
    const doc = S().doc
    const conns = doc.connectors.filter((c) => c.designator === op.at)
    if (conns.length === 0) {
      const known = doc.connectors.map((c) => c.designator)
      return [`no connector '${op.at}' (have: ${known.length ? known.join(', ') : 'none'})`]
    }
    if (conns.length > 1) return [`'${op.at}' names ${conns.length} connectors; cannot tell which one is meant`]
    const conn = conns[0]
    const rail = this.connectorRail(doc, conn.id)
    if (rail.length) return rail
    const n = op.count ?? 1
    let ref: PartRef | undefined
    if (n > 0) {
      const p = this.part(op.partNumber, 'accessory')
      if ('errors' in p) return p.errors
      ref = refOf(p.ok)
    } else if (!conn.accessories?.some((a) => a.partNumber === op.partNumber)) {
      return [`${op.at} has no accessory ${op.partNumber}`]
    }
    S().applyEdit((d) => {
      const c = d.connectors.find((x) => x.id === conn.id)!
      const kept = (c.accessories ?? []).filter((a) => a.partNumber !== op.partNumber)
      for (let i = 0; i < n; i++) kept.push({ ...ref! })
      if (kept.length) c.accessories = kept
      else delete c.accessories
    })
    this.summary.push(n > 0 ? `accessory ${op.at}: ${n} × ${op.partNumber}` : `accessory ${op.at}: removed ${op.partNumber}`)
    return []
  }

  /**
   * `cavity … populated` — undo a mistaken `empty` / `plugged`: the plug is cleared and the pin
   * and seal are re-filled from the housing record's defaults for that position (left empty
   * where the record names none). A cavity that is already populated is left exactly as it is
   * (its pin/seal may have been chosen by hand).
   */
  private populate(op: Extract<Op, { op: 'cavity' }>, connectorId: Id, cavityId: Id): string[] {
    if (op.plugPartNumber) return [`plugPartNumber is only for status 'plugged'`]
    const conn = S().doc.connectors.find((c) => c.id === connectorId)!
    const cav = conn.cavities.find((c) => c.id === cavityId)!
    if (cav.status === 'populated') {
      this.summary.push(`cavity ${op.at} already populated (unchanged)`)
      return []
    }
    // connectorRail passed: the housing record is complete, so its default pin/seal records are too.
    const housing = this.lib.catalog.part(conn.housing!.partNumber)!
    const tpl = housing.connector!.cavities.find((c) => c.position === cav.position)!
    const refFor = (pn: string | undefined) => {
      if (!pn) return undefined
      const p = this.lib.catalog.part(pn)
      return p ? refOf(p) : { partNumber: pn }
    }
    const pin = refFor(tpl.defaultPin)
    const seal = refFor(tpl.defaultSeal)
    S().applyEdit((d) => {
      const cv = d.connectors.flatMap((c) => c.cavities).find((c) => c.id === cavityId)!
      cv.status = 'populated'
      delete cv.plug
      if (pin) cv.pin = pin
      else delete cv.pin
      if (seal) cv.seal = seal
      else delete cv.seal
    })
    const filled = [pin && `pin ${pin.partNumber}`, seal && `seal ${seal.partNumber}`].filter(Boolean)
    this.summary.push(
      `cavity ${op.at} populated (${filled.length ? filled.join(', ') : `no default pin or seal in ${housing.partNumber}`})`
    )
    return []
  }

  private setWire(op: Extract<Op, { op: 'set-wire' }>): string[] {
    if (op.color === undefined && op.partNumber === undefined) return [`nothing to set (give color and/or partNumber)`]
    const w = this.oneWire(op.from, op.to, true)
    if ('errors' in w) return w.errors
    let color: WireColor | undefined
    if (op.color !== undefined) {
      const c = parseColor(op.color)
      if ('error' in c) return [c.error]
      color = c
    }
    let part: LibraryPart | undefined
    if (op.partNumber !== undefined) {
      const p = this.part(op.partNumber, 'wire')
      if ('errors' in p) return p.errors
      part = p.ok
    }
    // The colour rail against the record the wire will carry: the new one, else the one it has.
    const current = S().doc.wires.find((y) => y.id === w.ok)!
    const record = part ?? (current.spec?.partNumber ? this.lib.catalog.part(current.spec.partNumber) : undefined)
    if (record && record.kind === 'wire') {
      const clash = colorRail(record, color ?? current.color)
      if (clash) return [clash]
    }
    const spec = part ? refOf(part) : undefined
    S().applyEdit((d) => {
      const x = d.wires.find((y) => y.id === w.ok)!
      if (color) x.color = color
      if (part && spec) {
        x.spec = spec
        x.gauge = { ...part.wire!.gauge } // the wire part fixes the gauge (rail 2a)
      }
    })
    this.summary.push(
      `set wire ${op.from} → ${op.to}:${op.color ? ` colour ${op.color}` : ''}${op.partNumber ? ` part ${op.partNumber}` : ''}`
    )
    return []
  }

  private unwire(op: Extract<Op, { op: 'unwire' }>): string[] {
    // Removing a wire invents nothing, so the touched-connector rail does not apply.
    const w = this.oneWire(op.from, op.to, false)
    if ('errors' in w) return w.errors
    S().removeWires([w.ok])
    this.summary.push(`removed wire ${op.from} → ${op.to}`)
    return []
  }

  private remove(op: Extract<Op, { op: 'remove' }>): string[] {
    const doc = S().doc
    const bodies = [...doc.connectors, ...doc.freeTerminals, ...doc.splices].filter((b) => b.designator === op.ref)
    const cables = doc.cables.filter((c) => c.name === op.ref)
    const n = bodies.length + cables.length
    if (n === 0) {
      const known = [...allDesignators(doc), ...doc.cables.map((c) => c.name)]
      return [`no body or cable '${op.ref}' (have: ${known.length ? known.join(', ') : 'none'})`]
    }
    if (n > 1) return [`'${op.ref}' names ${n} bodies/cables; cannot tell which one is meant`]
    if (bodies.length) {
      const before = doc.wires.length
      S().removeElements({ bodyIds: [bodies[0].id], wireIds: [] })
      this.summary.push(`removed ${op.ref} and ${before - S().doc.wires.length} wire(s) on it`)
      return []
    }
    const cab = cables[0]
    const wireIds = doc.wires
      .filter(
        (w) =>
          w.cableId === cab.id ||
          cab.coreWireIds.includes(w.id) ||
          cab.shield?.drainWireId === w.id ||
          w.ends.some((e) => e.type === 'shield' && e.cableId === cab.id)
      )
      .map((w) => w.id)
    if (wireIds.length) S().removeWires(wireIds)
    // No store action removes a cable entity outright (removeWires drops a
    // cable once nothing references it); clear anything left that names it.
    S().applyEdit((d) => {
      d.cables = d.cables.filter((c) => c.id !== cab.id)
      d.placements = d.placements.filter((p) => p.refId !== cab.id)
      d.sleeving = d.sleeving.filter((s) => !(s.target.type === 'cable' && s.target.cableId === cab.id))
    })
    this.summary.push(`removed cable ${op.ref} and its ${wireIds.length} wire(s)`)
    return []
  }

  /** Resolve each `{from, to}` to its plain wire; a wire named twice is refused. Twists touch no connector. */
  private wireList(refs: WireRef[]): Resolved<Id[]> {
    const ids: Id[] = []
    const errors: string[] = []
    for (const r of refs) {
      const w = this.oneWire(r.from, r.to, false, (what, cable) =>
        `the wire ${r.from} → ${r.to} is ${what} of cable ${cable}; a cable's cores are twisted by its record (twistedPair / pair)`
      )
      if ('errors' in w) errors.push(...w.errors)
      else if (ids.includes(w.ok)) errors.push(`the wire ${r.from} → ${r.to} is named twice`)
      else ids.push(w.ok)
    }
    return errors.length ? { errors } : { ok: ids }
  }

  /**
   * `twist` — the app's "+ Twist": the span is the wires' shared routed run (`twistSpanSegments`),
   * left empty while any of them is unrouted (it fills in once they are routed on the formboard).
   * Refused: a wire already in a twist, routed wires with no shared run, a run that is not one
   * contiguous stretch, and fractions without a span (or start not before end on one segment).
   */
  private twist(op: Extract<Op, { op: 'twist' }>): string[] {
    const r = this.wireList(op.wires)
    if ('errors' in r) return r.errors
    const ids = r.ok
    const doc = S().doc
    const named = (id: Id) => {
      const i = ids.indexOf(id)
      return `${op.wires[i].from} → ${op.wires[i].to}`
    }
    const taken = ids.filter((id) => doc.twists.some((t) => t.wireIds.includes(id)))
    if (taken.length) return taken.map((id) => `the wire ${named(id)} is already in a twist; untwist it first`)
    const routed = ids.filter((id) => doc.wireRoutes.some((x) => x.wireId === id && x.path.length > 0))
    const span = twistSpanSegments(doc, ids)
    if (routed.length === ids.length && span.length === 0) return [`the wires share no routed run; nothing to twist along`]
    if (!isSpanContiguous(doc, span)) return [`the wires' shared run is not one contiguous stretch; twist them where they run together`]
    const hasFractions = op.startFraction !== undefined || op.endFraction !== undefined
    if (hasFractions && span.length === 0) return [`startFraction/endFraction need a span; the wires are not routed yet`]
    if (span.length === 1 && (op.startFraction ?? 0) >= (op.endFraction ?? 1))
      return [`startFraction ${op.startFraction ?? 0} must be before endFraction ${op.endFraction ?? 1} on a one-segment span`]
    const id = S().addTwist(ids, span)
    if (id === null) return [`the store refused the twist`]
    if (op.layLengthMm !== undefined || hasFractions) {
      S().applyEdit((d) => {
        const tw = d.twists.find((t) => t.id === id)!
        if (op.startFraction !== undefined) tw.span.startFraction = op.startFraction
        if (op.endFraction !== undefined) tw.span.endFraction = op.endFraction
        if (op.layLengthMm !== undefined) tw.layLengthMm = op.layLengthMm
      })
    }
    this.summary.push(
      `twisted ${ids.map(named).join(', ')}` +
        (span.length ? ` over ${span.length} segment(s)` : ' (not routed yet: the span fills in once they are)') +
        (op.layLengthMm !== undefined ? `, pitch ${op.layLengthMm} mm` : '')
    )
    return []
  }

  /** `untwist` — remove the one twist that holds every named wire. */
  private untwist(op: Extract<Op, { op: 'untwist' }>): string[] {
    const r = this.wireList(op.wires)
    if ('errors' in r) return r.errors
    const hits = S().doc.twists.filter((t) => r.ok.every((id) => t.wireIds.includes(id)))
    const names = op.wires.map((w) => `${w.from} → ${w.to}`).join(', ')
    if (hits.length === 0) return [`no twist holds ${names}`]
    if (hits.length > 1) return [`${hits.length} twists hold ${names}; name more of its wires`]
    S().removeTwist(hits[0].id)
    this.summary.push(`removed the twist of ${hits[0].wireIds.length} wires holding ${names}`)
    return []
  }

  // ── PLC schematic ──────────────────────────────────────────────────────

  /** Run a plan of `@shared/circuit`: it checks everything about the layout, and says what it did. */
  private circuit(plan: (doc: HarnessDocument) => CircuitEdit): string[] {
    const r = S().editCircuit(plan)
    if ('error' in r) return [r.error]
    this.summary.push(r.summary)
    return []
  }

  private rail(op: Extract<Op, { op: 'rail' }>): string[] {
    const found = op.splices.map((s) => spliceNamed(S().doc, s))
    const errors = found.flatMap((r) => ('error' in r ? [r.error] : []))
    if (errors.length) return errors
    const spliceIds = found.flatMap((r) => ('spliceId' in r ? [r.spliceId] : []))
    return this.circuit((d) => planRail(d, { name: op.name, side: op.side, spliceIds }))
  }

  private circuitGenerate(): string[] {
    const { dir, catalog } = this.lib
    const blocked = generateBlocked({ dir, parts: catalog.parts })
    return blocked ? [blocked] : this.circuit((d) => planGenerate(d, resolveUnits(d, catalog)))
  }

  private circuitPlace(op: Extract<Op, { op: 'circuit-place' }>): string[] {
    const doc = S().doc
    const units = resolveUnits(doc, this.lib.catalog)
    const ref = this.unitRef(doc, units, op.unit)
    if ('error' in ref) return [ref.error]
    const { ownerId, unit, has } = ref
    if (unit === undefined && has.length > 1)
      return [`${op.unit} has ${has.length} units; name one: ${this.unitNames(doc, ownerId, has)}`]
    const key = unit ?? has[0]
    if (!has.includes(key)) return [this.noUnit(doc, units, ownerId, has, unit)]
    const { sheet, column, row } = op
    return this.circuit((d) => planPlace(d, units, { ownerId, unit: key, sheet, column, row }))
  }

  /**
   * `circuit-unplace` also takes a unit that only a stored placement names: that is how a layout is
   * cleared of a part whose record is gone or was changed.
   */
  private circuitUnplace(op: Extract<Op, { op: 'circuit-unplace' }>): string[] {
    if (op.unit === undefined)
      return op.all ? this.circuit((d) => planUnplace(d, 'all')) : ['give either unit or all: true']
    if (op.all) return ['give either unit or all: true, not both']
    const doc = S().doc
    const units = resolveUnits(doc, this.lib.catalog)
    const ref = this.unitRef(doc, units, op.unit)
    if ('error' in ref) return [ref.error]
    const { ownerId, unit } = ref
    const stored = (doc.circuit?.placements ?? []).filter((p) => p.ownerId === ownerId).map((p) => p.unit)
    const has = [...new Set([...ref.has, ...stored])]
    if (unit === undefined ? !has.length : !has.includes(unit)) return [this.noUnit(doc, units, ownerId, has, unit)]
    // The box drawn for a device without a record is not stored: it stands for all that is.
    const standIn =
      unit !== undefined &&
      !stored.includes(unit) &&
      effectivePlacements(doc, units).some((p) => p.ownerId === ownerId && p.unit === unit)
    return this.circuit((d) => planUnplace(d, standIn ? { ownerId } : { ownerId, unit }))
  }

  private circuitSheet(op: Extract<Op, { op: 'circuit-sheet' }>): string[] {
    const { sheet, title, moveTo, remove } = op
    if (title === undefined && moveTo === undefined && !remove) return ['nothing to do (give title, moveTo or remove)']
    return this.circuit((d) => planSheet(d, sheet, { title, moveTo, remove }))
  }

  /** What `s` names, and the keys of the units its owner has. */
  private unitRef(
    doc: HarnessDocument,
    units: CircuitUnits,
    s: string
  ): { ownerId: Id; unit?: string; has: string[] } | { error: string } {
    const ref = parseUnitRef(doc, s)
    if ('error' in ref) return ref
    const has = units.list.filter((u) => u.ownerId === ref.ownerId).map((u) => u.key)
    // The whole text was tried first, but `A1.1` can be a device and also unit 1 of A1: one the library
    // knows, or one that only the layout still has, which `show` prints by that name too.
    const known = units.list.map((u) => ({ ownerId: u.ownerId, unit: u.key }))
    const other = [...known, ...(doc.circuit?.placements ?? [])].find(
      (u) => u.ownerId !== ref.ownerId && unitName(ownerName(doc, u.ownerId) ?? '', u.unit) === s
    )
    if (ref.unit === undefined && other) {
      // A splice has no longer name to be told apart by.
      const own = has.includes('self') ? '' : `name the device's own units (${this.unitNames(doc, ref.ownerId, has)}), or `
      return { error: `'${s}' is a body and also a unit of ${ownerName(doc, other.ownerId)}; ${own}change its designator` }
    }
    return { ...ref, has }
  }

  private unitNames(doc: HarnessDocument, ownerId: Id, keys: string[]): string {
    return keys.map((key) => unitName(ownerName(doc, ownerId)!, key)).join(', ')
  }

  /** Why an op cannot have this unit, or any unit of this owner. */
  private noUnit(doc: HarnessDocument, units: CircuitUnits, ownerId: Id, has: string[], unit?: string): string {
    const owner = ownerName(doc, ownerId)!
    const rail = doc.circuit?.rails.find((r) => r.spliceIds.includes(ownerId))
    if (rail) return `${owner} is in rail ${rail.name}, so it has no cell of its own.`
    // Anything but a cable has at least one unit.
    if (!has.length) return `${owner} has no unit: no wire ends on its shield`
    const record = units.missingRecords.find((m) => m.ownerId === ownerId)
    // `circuit-unplace` takes one that still has a place, so it does not get here with it.
    const placed = doc.circuit?.placements.some((p) => p.ownerId === ownerId && p.unit === unit)
    let why = placed ? '; the place it still has in the layout can only be unplaced' : ''
    if (record) why = `; ${incompleteReasons(record.partNumber, this.lib).join('; ')}`
    return `${owner} has no unit '${unit}' (units: ${this.unitNames(doc, ownerId, has)})${why}`
  }
}
