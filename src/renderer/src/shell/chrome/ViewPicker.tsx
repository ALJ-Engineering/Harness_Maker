import type { PaneView } from '../../store'

/**
 * The views a pane can show, in toggle order. Branch 2 widens `PaneView` with
 * the Parts table and the Connections table, and they land here.
 *
 * The dots are the design's per-view signal colours: the schematic takes the
 * accent, the formboard a green and the PLC schematic a violet of its own. They
 * are deliberate chrome literals, not print colours — nothing here reaches
 * `shared/print/`. `name` is the label inside a sentence.
 */
const VIEWS: { view: PaneView; label: string; name: string; dot: string }[] = [
  { view: 'schematic', label: 'Schematic', name: 'schematic', dot: 'var(--accent)' },
  { view: 'formboard', label: 'Formboard', name: 'formboard', dot: '#3ec26b' },
  { view: 'circuit', label: 'PLC schematic', name: 'PLC schematic', dot: '#9a7ff0' }
]

export interface ViewPickerProps {
  /** The view this pane is showing. */
  view: PaneView
  /** Chosen view. Only ever changes the ONE pane this picker belongs to. */
  onChange: (v: PaneView) => void
  /** "Left"/"Right" while the canvas is split; omitted when there is one pane. */
  side?: string
  /** The document is a PLC schematic; only then can a pane show it as one. */
  circuit?: boolean
}

/**
 * What one pane shows, as a segmented toggle like Single / Split: every view is
 * a button and the current one is pressed, so switching is one click, not a
 * menu. One instance per VISIBLE pane, so in the split view there are two and
 * each writes only its own side.
 */
export function ViewPicker({ view, onChange, side, circuit }: ViewPickerProps): React.JSX.Element {
  return (
    <div className="seg" role="group" aria-label={side ? `${side} pane view` : 'Pane view'}>
      {side && <span className="seg__side">{side}</span>}
      {VIEWS.filter((v) => v.view !== 'circuit' || circuit).map((v) => (
        <button
          key={v.view}
          className={`seg__btn${v.view === view ? ' seg__btn--on' : ''}`}
          aria-pressed={v.view === view}
          onClick={() => v.view !== view && onChange(v.view)}
          title={side ? `Show the ${v.name} in the ${side.toLowerCase()} pane` : `Show the ${v.name}`}
        >
          <span className="chip__dot" style={{ background: v.dot }} />
          <span className="seg__text">{v.label}</span>
        </button>
      ))}
    </div>
  )
}
