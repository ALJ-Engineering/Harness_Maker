import { circuitFindings } from '../circuit/findings'
import { layoutCircuit, type CircuitResult, type Reader } from '../circuit/layout'
import type { CircuitCatalog } from '../circuit/units'
import type { Finding } from '../drc/types'
import { isCircuit } from '../model/circuitLayout'
import type { HarnessDocument } from '../model/schema'
import { planBoard, type PartImages } from './board'
import { sheetMm } from './sheet'
import { boardFindings } from './sheetFindings'

/**
 * The findings about how the drawing prints, for either type. The app and
 * `harness check` list them after those of `runDrc`. `circuit` is a layout that
 * was already computed; without a `catalog` a PLC schematic is one of plain boxes.
 * `reader` is who is told what to do, the window if it is left out.
 */
export function drawingFindings(
  doc: HarnessDocument,
  o: { catalog?: CircuitCatalog; images?: PartImages; circuit?: CircuitResult; reader?: Reader }
): Finding[] {
  if (isCircuit(doc)) return circuitFindings(doc, o.circuit ?? layoutCircuit(doc, o.catalog), o.reader)
  return boardFindings(planBoard(doc, sheetMm(doc.drawing.sheet), undefined, o.images), doc)
}
