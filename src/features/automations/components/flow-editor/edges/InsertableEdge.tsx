import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react'
import { Plus } from '@phosphor-icons/react'
import { useFlowEditorCtx } from '../FlowEditorContext'

export function InsertableEdge(props: EdgeProps) {
  const {
    id, sourceX, sourceY, targetX, targetY,
    sourcePosition, targetPosition, sourceHandleId, targetHandleId,
    style, markerEnd,
  } = props
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition,
  })
  const { onEdgeInsertClick } = useFlowEditorCtx()

  // Edges de porta (sub-nós do Agente de IA) têm handles nomeados e UX de inserção própria.
  const canInsert = !sourceHandleId && !targetHandleId

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      {canInsert && (
        <EdgeLabelRenderer>
          <button
            className="nodrag nopan"
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
              width: 18,
              height: 18,
              borderRadius: '9999px',
              background: '#ffffff',
              border: '1.5px solid #94a3b8',
              color: '#475569',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              opacity: 0.65,
              transition: 'opacity 120ms, transform 120ms',
              cursor: 'pointer',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.transform += ' scale(1.15)' }}
            onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.65'; e.currentTarget.style.transform = e.currentTarget.style.transform.replace(' scale(1.15)', '') }}
            onClick={(e) => { e.stopPropagation(); onEdgeInsertClick(id) }}
            title="Inserir nó nesta conexão"
          >
            <Plus size={11} weight="bold" />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
