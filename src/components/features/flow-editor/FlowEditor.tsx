import { useCallback, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  BackgroundVariant,
  addEdge,
  type Connection,
  type ReactFlowInstance,
  useNodesState,
  useEdgesState,
  Panel,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'

import { toast } from 'sonner'
import { TriggerNode } from './nodes/TriggerNode'
import { ActionNode } from './nodes/ActionNode'
import { IfNode } from './nodes/IfNode'
import { SwitchNode } from './nodes/SwitchNode'
import { DelayNode } from './nodes/DelayNode'
import { FlowNodePalette } from './FlowNodePalette'
import { FlowConfigPanel } from './FlowConfigPanel'
import { FlowEditorToolbar } from './FlowEditorToolbar'
import { FlowManualRunModal } from './FlowManualRunModal'
import { FlowRunProvider, type NodeRunStatus } from './FlowRunContext'
import type { FlowAutomation, FlowNode, FlowEdge, FlowNodeLog } from './types'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const NODE_TYPES = {
  // Triggers
  trigger_lead_created: TriggerNode,
  trigger_lead_status_changed: TriggerNode,
  trigger_tag_added: TriggerNode,
  trigger_message_received: TriggerNode,
  trigger_form_submitted: TriggerNode,
  trigger_lead_in_group: TriggerNode,
  trigger_campaign_sent: TriggerNode,
  trigger_campaign_replied: TriggerNode,
  trigger_scheduled: TriggerNode,
  trigger_manual: TriggerNode,
  // Actions
  action: ActionNode,
  // Logic
  logic_if: IfNode,
  logic_switch: SwitchNode,
  logic_delay: DelayNode,
}

type Props = {
  flow: FlowAutomation
  onSave: (nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[]) => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onBack: () => void
  isSaving: boolean
}

export function FlowEditor({ flow, onSave, onToggleEnable, onBack, isSaving }: Props) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(flow.nodes as FlowNode[])
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(flow.edges as FlowEdge[])
  const [nodeStatuses, setNodeStatuses] = useState<Record<string, NodeRunStatus>>({})
  const [showRunModal, setShowRunModal] = useState(false)
  const reactFlowWrapper = useRef<HTMLDivElement>(null)
  const rfInstanceRef = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null)

  // Node selecionado
  const selectedNode = nodes.find(n => n.selected) ?? null

  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges(eds => addEdge({ ...connection, animated: flow.enabled }, eds))
    },
    [setEdges, flow.enabled],
  )

  const onInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    rfInstanceRef.current = instance
    instance.fitView({ padding: 0.2 })
  }, [])

  // Drag & drop da palette para o canvas
  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }, [])

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      if (!rfInstanceRef.current || !reactFlowWrapper.current) return

      const type = event.dataTransfer.getData('application/reactflow-type')
      const resource = event.dataTransfer.getData('application/reactflow-resource')
      if (!type) return

      const bounds = reactFlowWrapper.current.getBoundingClientRect()
      const position = rfInstanceRef.current.screenToFlowPosition({
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      })

      const DEFAULT_OP: Record<string, string> = {
        lead: 'update_field',
        tag: 'add_to_lead',
        group: 'add_lead',
        campaign: 'start_for_lead',
        whatsapp: 'send_message',
        email: 'send_email',
        http: 'request',
      }
      const actionResource = resource || 'lead'
      const newNode: FlowNode = {
        id: `${type}_${Date.now()}`,
        type: type as FlowNode['type'],
        position,
        data:
          type === 'action'
            ? { label: 'Ação', resource: actionResource, operation: DEFAULT_OP[actionResource] ?? 'update_field', payload: {} }
            : type === 'logic_if'
              ? { label: 'IF', field: '', operator: 'eq', value: '' }
              : type === 'logic_switch'
                ? { label: 'Switch', field: 'status', cases: [] }
                : type === 'logic_delay'
                  ? { label: 'Aguardar', amount: 1, unit: 'hour' }
                  : { label: '' },
      } as FlowNode

      setNodes(nds => [...nds, newNode])
    },
    [setNodes],
  )

  const onNodeDataChange = useCallback(
    (nodeId: string, newData: Partial<FlowNode['data']>) => {
      setNodes(nds =>
        nds.map(n => (n.id === nodeId ? { ...n, data: { ...n.data, ...newData } } : n)),
      )
    },
    [setNodes],
  )

  const handleSave = useCallback(async () => {
    const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))

    if (triggerNodes.length > 1) {
      toast.error('Cada fluxo permite apenas um gatilho. Remova os gatilhos extras antes de salvar.')
      return
    }

    await onSave(nodes, edges, triggerNodes.map(n => String(n.type)))
  }, [nodes, edges, onSave])

  const handleDeleteSelected = useCallback(() => {
    setNodes(nds => nds.filter(n => !n.selected))
    setEdges(eds => eds.filter(e => !e.selected))
  }, [setNodes, setEdges])

  const animateNodesLog = useCallback(async (nodesLog: FlowNodeLog[]) => {
    const acc: Record<string, NodeRunStatus> = {}
    for (const log of nodesLog) {
      acc[log.node_id] = 'running'
      setNodeStatuses({ ...acc })
      await sleep(600)
      acc[log.node_id] = log.status
      setNodeStatuses({ ...acc })
      await sleep(200)
    }
    setTimeout(() => setNodeStatuses({}), 4000)
  }, [])

  return (
    <FlowRunProvider value={{ nodeStatuses }}>
    <div className="flex flex-col h-full">
      <FlowEditorToolbar
        flowName={flow.name}
        enabled={flow.enabled}
        isSaving={isSaving}
        onBack={onBack}
        onSave={handleSave}
        onToggleEnable={onToggleEnable}
        onRun={() => setShowRunModal(true)}
      />

      <div className="flex flex-1 overflow-hidden">
        {/* Paleta de nodes */}
        <FlowNodePalette />

        {/* Canvas */}
        <div ref={reactFlowWrapper} className="flex-1 relative bg-slate-100">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onInit={onInit}
            onDrop={onDrop}
            onDragOver={onDragOver}
            nodeTypes={NODE_TYPES}
            fitView
            deleteKeyCode="Delete"
            onKeyDown={e => {
              if (e.key === 'Backspace') {
                e.preventDefault()
                e.stopPropagation()
                handleDeleteSelected()
              }
            }}
            defaultEdgeOptions={{
              animated: flow.enabled,
              style: { strokeWidth: 2, stroke: '#94a3b8' },
            }}
            connectionLineStyle={{ strokeWidth: 2, stroke: '#6366f1' }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1.5}
              color="#cbd5e1"
            />
            <Controls className="!shadow-md !rounded-lg !border !border-slate-200" />
            <MiniMap
              className="!shadow-md !rounded-lg !border !border-slate-200"
              nodeColor={node => {
                const t = String(node.type)
                if (t.startsWith('trigger_')) return '#fbbf24'
                if (t === 'action') return '#60a5fa'
                if (t.startsWith('logic_if')) return '#a78bfa'
                if (t.startsWith('logic_switch')) return '#a78bfa'
                if (t.startsWith('logic_delay')) return '#94a3b8'
                return '#94a3b8'
              }}
            />

            {/* Hint quando canvas vazio */}
            {nodes.length === 0 && (
              <Panel position="top-center" className="mt-16">
                <div className="bg-white rounded-xl shadow-md border border-slate-200 px-6 py-5 text-center max-w-xs">
                  <p className="text-slate-400 text-2xl mb-2">⚡</p>
                  <p className="text-slate-600 font-semibold text-sm">
                    Arraste um gatilho para começar
                  </p>
                  <p className="text-slate-400 text-xs mt-1">
                    Use a paleta à esquerda para adicionar nodes
                  </p>
                </div>
              </Panel>
            )}
          </ReactFlow>
        </div>

        {/* Painel de configuração */}
        <FlowConfigPanel
          selectedNode={selectedNode}
          onChangeData={onNodeDataChange}
        />
      </div>

      {showRunModal && (
        <FlowManualRunModal
          flow={flow}
          orgId={flow.org_id}
          onClose={() => setShowRunModal(false)}
          onRunComplete={animateNodesLog}
        />
      )}
    </div>
    </FlowRunProvider>
  )
}
