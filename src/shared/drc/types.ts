import type { Id } from '../model/schema'

export type Severity = 'error' | 'warning' | 'info'

export interface EntityRef {
  kind:
    | 'wire'
    | 'cavity'
    | 'connector'
    | 'splice'
    | 'segment'
    | 'branchPoint'
    | 'cable'
    | 'freeTerminal'
    | 'sleeving'
    | 'twist'
    // Not entities but things on the drawing, for the findings about how it prints:
    | 'block' // `pinout:<bodyId>`, `picture:<bodyId>`, `bom`, `tolerance` or `titleBlock`
    | 'text' // a formboard text, by its `textKey`
  id: Id
}

export interface Finding {
  ruleId: string
  severity: Severity
  message: string
  refs: EntityRef[]
  /** Where on the formboard it is (model mm), for a finding about a spot on the drawing. */
  at?: { x: number; y: number; w: number; h: number }
}
