import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'
import type { FormboardBodyData } from './toFlow'

/**
 * A formboard body — connector, free terminal or splice — drawn as ONE dot
 * (the printed glyph is `BODY_DOT_R`; on screen a 6×6 disc, `.node--fb-dot`,
 * the same size as a branch point) with a single centred handle whose id is the
 * route-node key `n:<refId>`. Its designator is a separate `formboardText`
 * node (`txt:body:<id>`), drawn and dragged like every other formboard text.
 */
export function FormboardBodyNode({
  data,
  selected
}: NodeProps<Node<FormboardBodyData>>): React.JSX.Element {
  // Zero-size transparent anchors on the node centre (see BranchNode for why
  // zero: a sized box puts the connection point half its width off centre).
  const anchor = {
    width: 0,
    height: 0,
    minWidth: 0,
    minHeight: 0,
    background: 'transparent',
    border: 'none',
    left: '50%',
    top: '50%',
    right: 'auto' as const,
    bottom: 'auto' as const,
    transform: 'translate(-50%,-50%)'
  }
  return (
    <div
      className={`node node--fb-dot node--fb-dot-${data.kind}${data.highlighted ? ' node--branch-hl' : ''}${selected ? ' node--fb-dot-selected' : ''}`}
      title={data.label}
    >
      <Handle id={data.handleId} type="source" position={Position.Right} style={anchor} />
      <Handle id={data.handleId} type="target" position={Position.Right} style={anchor} />
    </div>
  )
}
