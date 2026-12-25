import { useRef } from 'react'
import type { NodeProps, Node } from '@xyflow/react'
import { EDIT_LENGTH_EVENT } from './FormboardSegmentEdge'
import type { FormboardTextData, TextLeadersNodeData } from './toFlow'

/**
 * One formboard text, drawn with the SAME `<text>` markup the PDF prints
 * (`renderText`), in a box the size `computeFormboard` estimated for it. One
 * flow unit is one model mm, so the box is used verbatim as both the element
 * size and the SVG viewBox; the real glyphs may run a little past the estimate,
 * hence `overflow: visible`.
 *
 * Dragging it stores an offset from its auto position (`drawing.blocks.textOffsets`)
 * — or, for a free label, moves the label. Right-click resets a moved one.
 */
export function FormboardTextNode({ data, dragging }: NodeProps<Node<FormboardTextData>>): React.JSX.Element {
  // A run's text keeps the old click-to-type: a click that did not move (a drag
  // also ends in a click) opens its edge's length editor.
  const down = useRef<{ x: number; y: number } | null>(null)
  const isRun = /^b?len:/.test(data.key)
  const onClick = (e: React.MouseEvent): void => {
    const d = down.current
    if (!isRun || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3) return
    window.dispatchEvent(new CustomEvent(EDIT_LENGTH_EVENT, { detail: data.key.slice(data.key.indexOf(':') + 1) }))
  }
  return (
    <div
      className={`node--fb-text${data.moved ? ' node--fb-text-moved' : ''}${dragging ? ' node--fb-text-dragging' : ''}${data.highlighted ? ' node--fb-text-hl' : ''}`}
      style={{ width: data.w, height: data.h }}
      title={
        (data.moved ? 'Moved — drag to move, right-click to reset' : 'Drag to move') +
        (isRun ? '; click to type a length' : '')
      }
      onPointerDown={(e) => (down.current = { x: e.clientX, y: e.clientY })}
      onClick={onClick}
    >
      <svg
        width={data.w}
        height={data.h}
        viewBox={`0 0 ${data.w} ${data.h}`}
        style={{ display: 'block', overflow: 'visible' }}
        dangerouslySetInnerHTML={{ __html: data.svg }}
      />
    </div>
  )
}

/** The leaders of moved texts, drawn with the print's own markup; inert like the treatments. */
export function TextLeadersNode({ data }: NodeProps<Node<TextLeadersNodeData>>): React.JSX.Element {
  return (
    <svg
      width={data.w}
      height={data.h}
      viewBox={`${data.x} ${data.y} ${data.w} ${data.h}`}
      style={{ display: 'block', overflow: 'visible', pointerEvents: 'none' }}
      dangerouslySetInnerHTML={{ __html: data.svg }}
    />
  )
}
