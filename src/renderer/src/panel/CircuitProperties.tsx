import { useEffect, useRef, useState } from 'react'
import { planMoveRail, planRail, planRailChange, planUnplace, type CircuitEdit } from '@shared/circuit/edit'
import { generateBlocked, planGenerate } from '@shared/circuit/generate'
import { resolveUnits } from '@shared/circuit/units'
import { natCompare } from '@shared/model/anchors'
import type { HarnessDocument, Rail, Splice } from '@shared/model/schema'
import { useHarnessStore } from '../store'
import type { PartsLibrary } from '../usePartsLibrary'
import { Field, SelectEdit, TextEdit } from './fields'

type Side = Rail['side']
type Plan = (doc: HarnessDocument) => CircuitEdit

const SIDE_OPTS: { value: Side; label: string }[] = [
  { value: 'top', label: 'Top' },
  { value: 'bottom', label: 'Bottom' }
]

/** The splices that are in no rail, in the order of their names. */
export function freeSplices(doc: HarnessDocument): Splice[] {
  const used = new Set((doc.circuit?.rails ?? []).flatMap((r) => r.spliceIds))
  return doc.splices.filter((s) => !used.has(s.id)).sort((a, b) => natCompare(a.designator, b.designator))
}

const options = (splices: Splice[]): React.JSX.Element[] =>
  splices.map((s) => (
    <option key={s.id} value={s.id}>
      {s.designator}
    </option>
  ))

/**
 * What only a PLC schematic has, in the Document properties: its rails, and the
 * sheets as a whole. Every change is one undo step through `editCircuit`; where
 * a single unit goes is left to the command line and the agent tools.
 */
export function CircuitProperties({
  doc,
  library
}: {
  doc: HarnessDocument
  library: Pick<PartsLibrary, 'dir' | 'parts' | 'catalog'>
}): React.JSX.Element {
  return (
    <>
      <Rails doc={doc} />
      <Sheets doc={doc} library={library} />
    </>
  )
}

/** What the last action had to say. It goes away with the next change of the document, undo too. */
interface Said {
  about: HarnessDocument
  error: boolean
  text: string
}

/** Runs a plan as one undo step, and keeps what it says. */
function usePlan(doc: HarnessDocument): { said: Said | null; run: (plan: Plan, quiet?: boolean) => boolean } {
  const editCircuit = useHarnessStore((s) => s.editCircuit)
  const [said, setSaid] = useState<Said | null>(null)
  return {
    said: said?.about === doc ? said : null,
    /** `quiet`: the change shows for itself, so only a refusal is said. */
    run: (plan, quiet = false) => {
      const r = editCircuit(plan)
      const about = useHarnessStore.getState().doc
      if ('error' in r) setSaid({ about, error: true, text: r.error })
      else setSaid(quiet ? null : { about, error: false, text: r.summary })
      return !('error' in r)
    }
  }
}

/** Gives the focus back to the button that opened a form or question: once it is enabled again. */
function focusSoon(ref: React.RefObject<HTMLButtonElement | null>): void {
  requestAnimationFrame(() => ref.current?.focus())
}

/** Read out by a screen reader when it changes, so it is always there. */
function Message({ said }: { said: Said | null }): React.JSX.Element {
  return (
    <div className={said?.error ? 'pf-error' : 'plc__said'} role="status">
      {said?.text}
    </div>
  )
}

function Rails({ doc }: { doc: HarnessDocument }): React.JSX.Element {
  const { said, run } = usePlan(doc)
  const [adding, setAdding] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const rails = doc.circuit?.rails ?? []
  const bySide = SIDE_OPTS.map(({ value }) => rails.filter((r) => r.side === value))
  const free = freeSplices(doc)
  const names = new Map(doc.splices.map((s) => [s.id, s.designator]))
  const change = (id: string, c: Partial<Omit<Rail, 'id'>>): boolean => run((d) => planRailChange(d, id, c), true)

  return (
    <>
      <div className="panel__subhead">
        Rails
        <button
          ref={addRef}
          className="panel__add"
          title={free.length ? 'Add a rail' : 'Every splice is in a rail, or there is none yet'}
          disabled={adding || !free.length}
          onClick={() => setAdding(true)}
        >
          + Add
        </button>
      </div>
      <p className="plc__hint">
        A rail is a supply line across the sheets, such as +24 V or 0 V. It is made of splices: every wire to one of them
        is drawn to the line.
        {!rails.length && !free.length && ' Add a splice for each supply in the Schematic view first.'}
      </p>
      {rails.length > 0 && (
        <table className="cavtable cavtable--rails">
          <thead>
            <tr>
              <th>Name</th>
              <th title="Above or below the devices on the sheets">Side</th>
              <th />
            </tr>
          </thead>
          {bySide.flatMap((side) =>
            side.map((rail, i) => (
              <tbody key={rail.id}>
                <tr>
                  <td>
                    <TextEdit
                      label={`Name of rail ${rail.name}`}
                      value={rail.name}
                      // Commits here, so that a name that is refused does not stay in the field.
                      normalize={(name) => (change(rail.id, { name }) ? name.trim() : null)}
                      onCommit={() => {}}
                    />
                  </td>
                  <td>
                    <SelectEdit
                      label={`Side of rail ${rail.name}`}
                      value={rail.side}
                      options={SIDE_OPTS}
                      onCommit={(to) => change(rail.id, { side: to })}
                    />
                  </td>
                  <td className="plc__tools">
                    {([-1, 1] as const).map((by) => (
                      <button
                        key={by}
                        className="cavtable__del"
                        aria-label={`Move rail ${rail.name} ${by < 0 ? 'up' : 'down'}`}
                        title={by < 0 ? 'Move up' : 'Move down'}
                        disabled={by < 0 ? i === 0 : i === side.length - 1}
                        onClick={() => run((d) => planMoveRail(d, rail.id, by), true)}
                      >
                        {by < 0 ? '↑' : '↓'}
                      </button>
                    ))}
                    <button
                      className="cavtable__del"
                      aria-label={`Remove rail ${rail.name}`}
                      title="Remove the rail. Its splices and wires stay."
                      onClick={() => change(rail.id, { spliceIds: [] })}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
                <tr>
                  <td colSpan={3}>
                    <span className="pf__chips">
                      {rail.spliceIds.map((id) => (
                        <span key={id} className="pf__chip">
                          {names.get(id)}
                          <button
                            className="pf__chip-del"
                            aria-label={`Take ${names.get(id)} out of rail ${rail.name}`}
                            title={
                              rail.spliceIds.length > 1
                                ? 'Take this splice out of the rail'
                                : 'A rail needs a splice. To take this one out, remove the rail.'
                            }
                            disabled={rail.spliceIds.length === 1}
                            onClick={() => change(rail.id, { spliceIds: rail.spliceIds.filter((x) => x !== id) })}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {free.length > 0 && (
                        <select
                          className="pf__input plc__pick"
                          aria-label={`Add a splice to rail ${rail.name}`}
                          value=""
                          onChange={(e) => change(rail.id, { spliceIds: [...rail.spliceIds, e.target.value] })}
                        >
                          <option value="">+ Splice</option>
                          {options(free)}
                        </select>
                      )}
                    </span>
                  </td>
                </tr>
              </tbody>
            ))
          )}
        </table>
      )}
      {adding && (
        <NewRail
          free={free}
          rails={rails}
          onAdd={(plan) => run(plan, true)}
          onClose={() => {
            setAdding(false)
            focusSoon(addRef)
          }}
        />
      )}
      <Message said={said} />
    </>
  )
}

/** A rail before it is one: it needs a name and a splice. */
function NewRail({
  free,
  rails,
  onAdd,
  onClose
}: {
  free: Splice[]
  rails: Rail[]
  onAdd: (plan: Plan) => boolean
  onClose: () => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [side, setSide] = useState<Side>('top')
  const [spliceId, setSpliceId] = useState('')
  // The same name would replace the rail that has it.
  const taken = rails.some((r) => r.name.trim() === name.trim())
  const missing = !name.trim() ? 'Give the rail a name' : taken ? 'There is already a rail with this name' : !spliceId && 'Choose a splice'
  return (
    <form
      className="plc__new"
      onSubmit={(e) => {
        e.preventDefault()
        if (!missing && onAdd((d) => planRail(d, { name, side, spliceIds: [spliceId] }))) onClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <Field label="Name">
        <input
          className="pf__input"
          autoFocus
          value={name}
          placeholder="for example +24 V"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Side">
        <SelectEdit value={side} options={SIDE_OPTS} onCommit={setSide} />
      </Field>
      <Field label="First splice">
        <select className="pf__input" value={spliceId} onChange={(e) => setSpliceId(e.target.value)}>
          <option value="">Choose…</option>
          {options(free)}
        </select>
      </Field>
      <div className="plc__actions">
        <button className="panel__add" type="submit" disabled={!!missing} title={missing || undefined}>
          Add rail
        </button>
        <button className="panel__add" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
      {taken && name.trim() && <div className="pf-error">{missing}</div>}
    </form>
  )
}

function Sheets({
  doc,
  library
}: {
  doc: HarnessDocument
  library: Pick<PartsLibrary, 'dir' | 'parts' | 'catalog'>
}): React.JSX.Element {
  const { said, run } = usePlan(doc)
  const [asking, setAsking] = useState(false)
  const clearRef = useRef<HTMLButtonElement>(null)
  const generateRef = useRef<HTMLButtonElement>(null)
  const blocked = generateBlocked(library)
  const placed = !!(doc.circuit?.sheets.length || doc.circuit?.placements.length)
  // An undo can take away what the question is about.
  useEffect(() => {
    if (!placed) setAsking(false)
  }, [placed])

  return (
    <>
      <div className="panel__subhead">Sheets</div>
      <p className="plc__hint">
        Generate places every wired device that is not on a sheet yet. What is already placed stays where it is. A
        device can have several units, such as the coil and the contacts of a contactor, and each gets a place of its
        own. A part whose library record has no symbol is drawn as a plain box.
        {!library.dir && ' No parts library folder is set, so every device will be a plain box.'}
      </p>
      <div className="plc__actions">
        <button
          ref={generateRef}
          className="panel__add panel__add--primary"
          title={blocked ?? 'Place what is not on a sheet yet'}
          disabled={blocked !== null}
          onClick={() => {
            setAsking(false)
            run((d) => planGenerate(d, resolveUnits(d, library.catalog)))
          }}
        >
          Generate
        </button>
        <button
          ref={clearRef}
          className="panel__add"
          title={placed ? 'Take everything off the sheets, to generate them again' : 'Nothing is placed yet'}
          disabled={!placed || asking}
          onClick={() => setAsking(true)}
        >
          Clear layout…
        </button>
      </div>
      {blocked && <div className="plc__said">{blocked}</div>}
      {asking && placed && (
        <ClearQuestion
          onYes={() => {
            run((d) => planUnplace(d, 'all'))
            setAsking(false)
            generateRef.current?.focus()
          }}
          onNo={() => {
            setAsking(false)
            focusSoon(clearRef)
          }}
        />
      )}
      <Message said={said} />
    </>
  )
}

/** Asked in the panel, not in a window of its own: the focus goes to it, Escape leaves it. */
function ClearQuestion({ onYes, onNo }: { onYes: () => void; onNo: () => void }): React.JSX.Element {
  return (
    <div
      className="plc__ask"
      role="alertdialog"
      aria-label="Clear layout"
      aria-describedby="plc-clear-question"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onNo()
      }}
    >
      <div id="plc-clear-question">
        Remove all sheets, and take every device off them? The devices, wires and rails stay. Undo brings the sheets back.
      </div>
      <div className="plc__actions">
        <button className="panel__add" autoFocus onClick={onNo}>
          Keep them
        </button>
        <button className="panel__add" onClick={onYes}>
          Clear layout
        </button>
      </div>
    </div>
  )
}
