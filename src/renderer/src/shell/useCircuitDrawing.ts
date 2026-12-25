import { useDeferredValue, useMemo } from 'react'
import { layoutCircuit, type CircuitResult } from '@shared/circuit/layout'
import type { CircuitCatalog } from '@shared/circuit/units'
import { isCircuit } from '@shared/model/circuitLayout'
import type { HarnessDocument } from '@shared/model/schema'

/** A PLC schematic and its layout, always of the same document. */
export interface CircuitDrawing {
  doc: HarnessDocument
  layout: CircuitResult
}

/**
 * The layout of the open document, computed once for everything that shows it;
 * null for a formboard, and for the moment before a PLC schematic has one.
 *
 * It is computed from a DEFERRED document: a big schematic takes tens of
 * milliseconds, so an edit (a drag on the formboard, a field) is on screen first,
 * and the layout follows in a render of its own. In between, `doc` here is the
 * document before the edit: use it with `layout`, never the store's.
 */
export function useCircuitDrawing(doc: HarnessDocument, catalog: CircuitCatalog | undefined): CircuitDrawing | null {
  const circuit = isCircuit(doc)
  const source = useDeferredValue(circuit ? doc : null)
  const drawing = useMemo(() => source && { doc: source, layout: layoutCircuit(source, catalog) }, [source, catalog])
  return circuit ? drawing : null
}
