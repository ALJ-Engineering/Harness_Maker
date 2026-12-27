import { useEffect } from 'react'
import { DRAWING_TYPE_LABEL } from '@shared/model/describe'
import type { DrawingType } from '@shared/model/schema'

const CHOICES: { type: DrawingType; text: string }[] = [
  {
    type: 'formboard',
    text: 'Connectors and the wires between them, laid out at full size to build the harness on.'
  },
  {
    type: 'circuit',
    text: 'The wiring of a control cabinet as circuit diagrams on numbered A3 sheets, with standard symbols.'
  }
]

/** One button for each drawing type. The first has the focus, so Enter gives a formboard harness as before. */
export function NewChoices({ onChoose }: { onChoose: (type: DrawingType) => void }): React.JSX.Element {
  return (
    <div className="new__choices">
      {CHOICES.map(({ type, text }, i) => (
        <button key={type} className="new__choice" autoFocus={i === 0} onClick={() => onChoose(type)}>
          <strong>{DRAWING_TYPE_LABEL[type]}</strong>
          <span>{text}</span>
        </button>
      ))}
    </div>
  )
}

/** File ▸ New: which drawing type to start with. Shown once the user may lose the open document. */
export function NewDialog({
  onChoose,
  onClose
}: {
  onChoose: (type: DrawingType) => void
  onClose: () => void
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal__backdrop" onClick={onClose}>
      <div className="modal new" role="dialog" aria-modal="true" aria-label="New" onClick={(e) => e.stopPropagation()}>
        <h3>New</h3>
        <NewChoices onChoose={onChoose} />
        <div className="modal__hint">You can change this later, under Drawing type in the document properties.</div>
        <div className="modal__actions">
          <button className="panel__add" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
