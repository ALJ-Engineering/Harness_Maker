import type { EntityRef, Finding } from '../drc/types'
import type { HarnessDocument } from '../model/schema'
import type { BoardPlan } from './board'
import type { BoardOverlap } from './overlaps'
import { bodyOf, nameOf, segmentEnds } from './names'

/** `ruleId` of every finding about something the one printed sheet cuts off. */
export const OUTSIDE_SHEET_RULE = 'outside-sheet'
/** `ruleId` of every finding about two things printed on top of each other. */
export const OVERLAP_RULE = 'overlap'

const PREFIX = 'outside-sheet:'

/**
 * `planBoard`'s `outside-sheet:` warnings as DRC findings — one `warning` per
 * item that would be cut off the one printed sheet (spec §1: flagged, not
 * accommodated). Anything else in the list is ignored; an id that no
 * longer resolves is named by the id itself rather than dropped, so a finding
 * never silently disappears.
 *
 * Codes (see `BoardPlan.warnings`): `body` / `branch` / `segment` / `label`
 * `:<id>`, and `block:<pinout|picture|bom|tolerance>:<id>`. Bodies, branch points and
 * segments carry a ref so the DRC panel can jump to them; labels and blocks
 * are not DRC entities and carry none.
 */
export function outsideSheetFindings(warnings: string[], doc: HarnessDocument): Finding[] {
  const out: Finding[] = []
  const add = (subject: string, refs: EntityRef[]): void => {
    out.push({
      ruleId: OUTSIDE_SHEET_RULE,
      severity: 'warning',
      message: `${subject} is outside the drawing sheet`,
      refs
    })
  }
  for (const w of warnings) {
    if (!w.startsWith(PREFIX)) continue
    const rest = w.slice(PREFIX.length)
    const colon = rest.indexOf(':')
    const kind = rest.slice(0, colon)
    const id = rest.slice(colon + 1)
    switch (kind) {
      case 'body': {
        const b = bodyOf(doc, id)
        add(b?.name ?? id, b ? [b.ref] : [])
        break
      }
      case 'branch':
        add('A branch point', [{ kind: 'branchPoint', id }])
        break
      case 'segment': {
        const seg = doc.segments.find((s) => s.id === id)
        add(
          seg ? `Segment ${segmentEnds(doc, seg)}` : `Segment ${id}`,
          [{ kind: 'segment', id }]
        )
        break
      }
      case 'label': {
        const l = doc.labels.find((x) => x.id === id)
        add(l ? `Label "${l.text}"` : `Label ${id}`, [])
        break
      }
      case 'block': {
        const c2 = id.indexOf(':')
        const blockKind = id.slice(0, c2)
        const refId = id.slice(c2 + 1)
        if (blockKind === 'bom') add('BOM block', [])
        else if (blockKind === 'tolerance') add('Length tolerance table', [])
        else if (blockKind === 'picture') add(`Picture of ${nameOf(doc, refId)}`, [])
        else if (blockKind === 'pinout') add(`Pinout table for ${nameOf(doc, refId)}`, [])
        else add(`Block ${refId}`, [])
        break
      }
    }
  }
  return out
}

const capitalised = (s: string): string => s[0].toUpperCase() + s.slice(1)

/** The plan's overlaps as DRC findings: one `warning` per pair, naming both, with where on the board it is. */
export function overlapFindings(overlaps: BoardOverlap[]): Finding[] {
  return overlaps.map(({ a, b, at }) => ({
    ruleId: OVERLAP_RULE,
    severity: 'warning',
    message: `${capitalised(a.name)} overlaps ${b.name}`,
    refs: [a.ref, b.ref],
    at
  }))
}

/**
 * Everything a board plan has to say about how the drawing prints. The DRC
 * panel, the export dialog, the headless export and the CLI all list exactly
 * these.
 */
export function boardFindings(plan: Pick<BoardPlan, 'warnings' | 'overlaps'>, doc: HarnessDocument): Finding[] {
  return [...outsideSheetFindings(plan.warnings, doc), ...overlapFindings(plan.overlaps)]
}
