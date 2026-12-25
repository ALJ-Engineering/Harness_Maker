import { useHarnessStore } from '../store'
import { Field, TextEdit, SelectEdit, NumberEdit } from './fields'
import type { HarnessDocument, PaperSize, Approval, DrawingType } from '@shared/model/schema'
import {
  DEFAULT_CONFIDENTIALITY,
  PLOTTER_MAX_LENGTH_MM,
  PLOTTER_ROLL_WIDTH_MM,
  isRollPaper,
  plotterMinLengthMm
} from '@shared/model/schema'
import { plotterLengthMm, withPaper } from './sheetEdit'
import { ToleranceProperties } from './ToleranceProperties'
import { CircuitProperties } from './CircuitProperties'
import { planDrawingType } from '@shared/circuit/edit'
import { isCircuit } from '@shared/model/circuitLayout'
import { DRAWING_TYPE_LABEL } from '@shared/model/describe'
import type { PartsLibrary } from '../usePartsLibrary'

const TYPE_OPTS = (['formboard', 'circuit'] as const).map((value) => ({ value, label: DRAWING_TYPE_LABEL[value] }))

const PAPER_OPTS: { value: PaperSize; label: string }[] = [
  { value: 'A4', label: 'A4' },
  { value: 'A3', label: 'A3' },
  { value: 'A2', label: 'A2' },
  { value: 'A1', label: 'A1' },
  { value: 'A0', label: 'A0' },
  { value: 'Plotter', label: `Plotter (${PLOTTER_ROLL_WIDTH_MM.Plotter} mm roll)` },
  { value: 'Plotter297', label: `Plotter (${PLOTTER_ROLL_WIDTH_MM.Plotter297} mm roll)` }
]

const ORIENTATION_OPTS: { value: 'portrait' | 'landscape'; label: string }[] = [
  { value: 'portrait', label: 'Portrait' },
  { value: 'landscape', label: 'Landscape' }
]

type ApprovalKey = 'drawnBy' | 'engApproved' | 'mfgApproved' | 'qa'

const APPROVAL_ROWS: { key: ApprovalKey; label: string }[] = [
  { key: 'drawnBy', label: 'Drawn by' },
  { key: 'engApproved', label: 'Eng approved' },
  { key: 'mfgApproved', label: 'Mfg approved' },
  { key: 'qa', label: 'QA' }
]

/**
 * Document-level properties shown when nothing is selected: the drawing type,
 * for a PLC schematic its rails and sheets (`CircuitProperties`), the drawing sheet
 * (paper + orientation, and the roll length for the plotter — the one sheet the
 * formboard shows and the PDF prints; it grows right and down from its pinned
 * top-left, `drawing.sheetOrigin`, which nothing here touches) and the
 * title-block form, then the length-tolerance table (`ToleranceProperties`).
 * All fields go through `setSheet`/`setTitleBlock` — a committed empty string
 * clears the field (stored as `undefined`) rather than persisting `""`, so the
 * block stays clean for export/print.
 */
export function DocumentProperties({
  doc,
  library
}: {
  doc: HarnessDocument
  library: Pick<PartsLibrary, 'dir' | 'parts' | 'catalog'>
}): React.JSX.Element {
  const editCircuit = useHarnessStore((s) => s.editCircuit)
  const setSheet = useHarnessStore((s) => s.setSheet)
  const setTitleBlock = useHarnessStore((s) => s.setTitleBlock)
  const gridVisible = useHarnessStore((s) => s.gridVisible)
  const gridMm = useHarnessStore((s) => s.gridMm)
  const setGridVisible = useHarnessStore((s) => s.setGridVisible)
  const setGridMm = useHarnessStore((s) => s.setGridMm)
  const tb = doc.drawing.titleBlock ?? {}
  const circuit = isCircuit(doc)

  const setField =
    (field: 'title' | 'partNumber' | 'description' | 'revision' | 'confidentiality') =>
    (v: string): void =>
      setTitleBlock({ [field]: v === '' ? undefined : v })

  const setApproval =
    (key: ApprovalKey, part: keyof Approval) =>
    (v: string): void => {
      const cur = tb[key]
      setTitleBlock({ [key]: { ...cur, [part]: v === '' ? undefined : v } })
    }

  return (
    <div className="panel__section">
      <div className="panel__kind">Document</div>

      <Field label="Drawing type">
        <SelectEdit<DrawingType>
          value={doc.drawing.type ?? 'formboard'}
          options={TYPE_OPTS}
          onCommit={(type) => editCircuit((d) => planDrawingType(d, type))}
        />
      </Field>
      {circuit && <CircuitProperties doc={doc} library={library} />}

      <div className="panel__subhead">{circuit ? 'Formboard sheet' : 'Sheet'}</div>
      {circuit && <p className="plc__hint">For the Formboard view only. The PLC schematic always prints on A3 landscape.</p>}
      <Field label="Paper">
        <SelectEdit
          value={doc.drawing.sheet.paper}
          options={PAPER_OPTS}
          onCommit={(paper) => setSheet(withPaper(doc.drawing.sheet, paper))}
        />
      </Field>
      {isRollPaper(doc.drawing.sheet.paper) && (
        <Field label="Roll length (mm)">
          <NumberEdit
            value={doc.drawing.sheet.lengthMm}
            min={plotterMinLengthMm(doc.drawing.sheet.paper)}
            max={PLOTTER_MAX_LENGTH_MM}
            step={1}
            onCommit={(v) => {
              const lengthMm = plotterLengthMm(v, doc.drawing.sheet.paper)
              if (lengthMm !== undefined) setSheet({ ...doc.drawing.sheet, lengthMm })
            }}
          />
        </Field>
      )}
      <Field label="Orientation">
        <SelectEdit
          value={doc.drawing.sheet.orientation}
          options={ORIENTATION_OPTS}
          onCommit={(orientation) => setSheet({ ...doc.drawing.sheet, orientation })}
        />
      </Field>

      <div className="panel__subhead">Grid (view only)</div>
      <Field label="Show grid">
        <input type="checkbox" checked={gridVisible} onChange={(e) => setGridVisible(e.target.checked)} />
      </Field>
      <Field label="Spacing (mm)">
        <NumberEdit
          value={gridMm}
          min={1}
          max={1000}
          step={1}
          onCommit={(v) => {
            if (v !== undefined) setGridMm(v)
          }}
        />
      </Field>

      <div className="panel__subhead">Title block</div>
      <Field label="Title">
        <TextEdit value={tb.title ?? ''} onCommit={setField('title')} />
      </Field>
      <Field label="Part number">
        <TextEdit value={tb.partNumber ?? ''} onCommit={setField('partNumber')} />
      </Field>
      <Field label="Description">
        <TextEdit multiline value={tb.description ?? ''} onCommit={setField('description')} />
      </Field>
      <Field label="Revision">
        <TextEdit value={tb.revision ?? ''} onCommit={setField('revision')} />
      </Field>

      {APPROVAL_ROWS.map(({ key, label }) => (
        <Field key={key} label={label}>
          <span className="pf__colorrow">
            <TextEdit
              value={tb[key]?.name ?? ''}
              placeholder="name"
              onCommit={setApproval(key, 'name')}
            />
            <TextEdit
              value={tb[key]?.date ?? ''}
              placeholder="YYYY-MM-DD"
              onCommit={setApproval(key, 'date')}
            />
          </span>
        </Field>
      ))}

      <Field label="Confidentiality">
        <TextEdit
          multiline
          value={tb.confidentiality ?? ''}
          placeholder={DEFAULT_CONFIDENTIALITY}
          onCommit={setField('confidentiality')}
        />
      </Field>

      <ToleranceProperties table={doc.drawing.toleranceTable} circuit={circuit} />
    </div>
  )
}
