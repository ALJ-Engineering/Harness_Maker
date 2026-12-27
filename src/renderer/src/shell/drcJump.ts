import type { EntityRef, Finding } from '@shared/drc'
import type { HarnessDocument } from '@shared/model/schema'
import { BLOCK_NODE_ID, TEXT_NODE_PREFIX } from '../flow/toFormboard'
import type { PaneView } from '../store'

/**
 * A React Flow element a DRC finding can be jumped to. `kind` is what the shell
 * needs to build a `Selection` — a node id and an edge id are drawn from
 * different namespaces and inspected by different editors.
 */
export interface FlowTarget {
  kind: 'node' | 'edge'
  id: string
}

const isBlockKind = (k: string): k is keyof typeof BLOCK_NODE_ID => k in BLOCK_NODE_ID

/**
 * The element that stands for `ref` in ONE view, or null if that view draws no
 * such element. This is mode-dependent and that is the whole point: the two
 * projections do not contain the same things.
 *
 * - connector/splice/freeTerminal → the node id (a body is a node in both views)
 * - branchPoint → a formboard node; **null in the schematic**, which has no
 *   branch points at all. Returning the id anyway would send a jump at a pane
 *   that cannot show it, and — single-pane — render the finding as
 *   clickable-but-dead.
 * - cavity → the owning connector's node (cavities are handles, not nodes)
 * - wire → schematic: the edge id; formboard: null (there, edges are segments)
 * - segment → formboard: the edge id; schematic: null
 * - block/text → a formboard node; the title block is part of the sheet node, so null
 * - cable/sleeving/twist → not nodes or edges in either view
 *
 * A PLC schematic is a picture of a page: it has none of them.
 */
export function refFlowTarget(
  doc: HarnessDocument,
  ref: EntityRef,
  viewMode: PaneView
): FlowTarget | null {
  if (viewMode === 'circuit') return null
  switch (ref.kind) {
    case 'connector':
    case 'splice':
    case 'freeTerminal':
      return { kind: 'node', id: ref.id }
    case 'branchPoint':
      return viewMode === 'formboard' ? { kind: 'node', id: ref.id } : null
    case 'cavity': {
      const owner = doc.connectors.find((c) => c.cavities.some((cv) => cv.id === ref.id))
      return owner ? { kind: 'node', id: owner.id } : null
    }
    case 'wire':
      return viewMode === 'schematic' ? { kind: 'edge', id: ref.id } : null
    case 'segment':
      return viewMode === 'formboard' ? { kind: 'edge', id: ref.id } : null
    case 'text':
      return viewMode === 'formboard' ? { kind: 'node', id: `${TEXT_NODE_PREFIX}${ref.id}` } : null
    case 'block': {
      const colon = ref.id.indexOf(':')
      const kind = colon < 0 ? ref.id : ref.id.slice(0, colon)
      if (viewMode !== 'formboard' || !isBlockKind(kind)) return null
      return { kind: 'node', id: BLOCK_NODE_ID[kind](ref.id.slice(colon + 1)) }
    }
    default:
      return null
  }
}

/**
 * The element a DRC jump should select, given the views currently on screen in
 * preference order — **focused pane first**, then the other visible one. The
 * first view that can draw the ref wins; if none can, the jump is a no-op
 * rather than a selection nothing displays.
 *
 * Ordering matters only for which pane's mode decides; the resulting id is the
 * shell's, and both panes read it back, so the element lights up wherever it
 * can be drawn.
 */
export function resolveJumpTarget(
  doc: HarnessDocument,
  ref: EntityRef,
  views: readonly PaneView[]
): FlowTarget | null {
  for (const v of views) {
    const t = refFlowTarget(doc, ref, v)
    if (t) return t
  }
  return null
}

/** Every formboard node and edge a finding is about, for highlighting them together. */
export function formboardIds(doc: HarnessDocument, f: Finding): string[] {
  return f.refs.flatMap((r) => refFlowTarget(doc, r, 'formboard')?.id ?? [])
}

/**
 * Which pane shows a spot on the formboard: the focused one if it is a
 * formboard, else the other visible one, else the focused one after switching
 * its view.
 */
export function revealSide(
  panes: { split: boolean; left: PaneView; right: PaneView },
  active: 'left' | 'right'
): { side: 'left' | 'right'; switchView: boolean } {
  const other = active === 'left' ? 'right' : 'left'
  if (panes[active] === 'formboard') return { side: active, switchView: false }
  if (panes.split && panes[other] === 'formboard') return { side: other, switchView: false }
  return { side: active, switchView: true }
}

/**
 * Stable key for a finding across recomputes: its rule, what it refers to, and
 * its message, so that several ref-less findings of one rule (the
 * `repaired-on-load` notices) dismiss one at a time. A finding about a spot on
 * the drawing is known by its two refs alone: its message quotes texts, and a
 * length changes with every drag.
 */
export function findingKey(f: Finding): string {
  return f.ruleId + '|' + f.refs.map((r) => r.kind + ':' + r.id).join(',') + '|' + (f.at ? '' : f.message)
}
