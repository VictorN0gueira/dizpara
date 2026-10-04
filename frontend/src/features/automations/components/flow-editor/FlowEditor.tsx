import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  BackgroundVariant,
  type Connection,
  type ReactFlowInstance,
  useNodesState,
  useEdgesState,
  Panel,
  type Viewport,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './canvas.css'

import { toast } from 'sonner'
import { useTheme } from '@/app/providers/ThemeContext'
import { TriggerNode } from './nodes/TriggerNode'
import { ActionNode } from './nodes/ActionNode'
import { AiAgentNode } from './nodes/AiAgentNode'
import { LlmModelNode } from './nodes/LlmModelNode'
import { HttpToolNode } from './nodes/HttpToolNode'
import { CalculatorToolNode } from './nodes/CalculatorToolNode'
import { KnowledgeBaseToolNode } from './nodes/KnowledgeBaseToolNode'
import { McpToolNode } from './nodes/McpToolNode'
import { SimpleMemoryNode } from './nodes/SimpleMemoryNode'
import { IfNode } from './nodes/IfNode'
import { SwitchNode } from './nodes/SwitchNode'
import { DelayNode } from './nodes/DelayNode'
import { FlowNodePalette } from './FlowNodePalette'
import { FlowConfigPanel } from './FlowConfigPanel'
import { FlowEditorToolbar } from './FlowEditorToolbar'
import { FlowManualRunModal } from './FlowManualRunModal'
import { FlowRunProvider, type NodeRunStatus } from './FlowRunContext'
import { FlowEditorContext, type PortType } from './FlowEditorContext'
import { PortNodeSelectorPanel } from './PortNodeSelectorPanel'
import { EdgeInsertPanel } from './EdgeInsertPanel'
import { InsertableEdge } from './edges/InsertableEdge'
import FlowRunsLog from './FlowRunsLog'
import type { FlowAutomation, FlowNode, FlowEdge, FlowNodeLog } from './types'
import { NODE_ACCENT } from './theme'
import { getNodeIssues } from './nodeValidation'
import { getDefaultNodeData, generateNodeAlias, ALIAS_ELIGIBLE_TYPES } from './nodeDefaults'
import { FlowValidationProvider } from './FlowValidationContext'
import { validateFlow } from './validateFlow'
import { useFlowHistory } from './history/useFlowHistory'
import { createAddNodeCommand, createAddEdgeCommand, createRemoveNodesAndEdgesCommand, createUpdateNodeCommand } from './history/commands'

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
  ai_agent: AiAgentNode,
  llm_model: LlmModelNode,
  http_tool: HttpToolNode,
  calculator_tool: CalculatorToolNode,
  knowledge_base_tool: KnowledgeBaseToolNode,
  mcp_tool: McpToolNode,
  simple_memory: SimpleMemoryNode,
  // Logic
  logic_if: IfNode,
  logic_switch: SwitchNode,
  logic_delay: DelayNode,
}

const EDGE_TYPES = {
  default: InsertableEdge,
}

type Props = {
  flow: FlowAutomation
  onSave: (nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[], viewport: Viewport, isManual?: boolean) => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onBack: () => void
  isSaving: boolean
  onOpenHistory: () => void
}

export function FlowEditor({ flow, onSave, onToggleEnable, onBack, isSaving, onOpenHistory }: Props) {
  const { theme } = useTheme()
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(flow.nodes as FlowNode[])
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(flow.edges as FlowEdge[])
  const history = useFlowHistory()

  const dragStartPositionRef = useRef<{ id: string; position: { x: number; y: number } } | null>(null)

  const onNodeDragStart = useCallback((_event: MouseEvent | TouchEvent, node: FlowNode) => {
    dragStartPositionRef.current = { id: node.id, position: { ...node.position } }
  }, [])

  const onNodeDragStop = useCallback((_event: MouseEvent | TouchEvent, node: FlowNode) => {
    const start = dragStartPositionRef.current
    dragStartPositionRef.current = null
    if (!start || start.id !== node.id) return
    if (start.position.x === node.position.x && start.position.y === node.position.y) return
    history.runCommand(
      createUpdateNodeCommand(node.id, { position: start.position }, { position: node.position }, setNodes),
      { skipExecute: true },
    )
  }, [setNodes, history])

  // Arrastar uma seleção com vários nós dispara onSelectionDrag* (não
  // onNodeDrag*) — precisa de handlers próprios para o undo cobrir o
  // movimento em grupo, não só o de um nó isolado.
  const selectionDragStartRef = useRef<Map<string, { x: number; y: number }> | null>(null)

  const onSelectionDragStart = useCallback((_event: React.MouseEvent, draggedNodes: FlowNode[]) => {
    const positions = new Map<string, { x: number; y: number }>()
    for (const n of draggedNodes) positions.set(n.id, { ...n.position })
    selectionDragStartRef.current = positions
  }, [])

  const onSelectionDragStop = useCallback((_event: React.MouseEvent, draggedNodes: FlowNode[]) => {
    const startPositions = selectionDragStartRef.current
    selectionDragStartRef.current = null
    if (!startPositions) return
    const commands = draggedNodes
      .map(node => {
        const start = startPositions.get(node.id)
        if (!start || (start.x === node.position.x && start.y === node.position.y)) return null
        return createUpdateNodeCommand(node.id, { position: start }, { position: node.position }, setNodes)
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
    if (commands.length === 0) return
    history.runBulkCommand(commands)
  }, [setNodes, history])

  const [nodeStatuses, setNodeStatuses] = useState<Record<string, NodeRunStatus>>({})
  const [showRunModal, setShowRunModal] = useState(false)
  const reactFlowWrapper = useRef<HTMLDivElement>(null)
  const rfInstanceRef = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null)
  const viewportRef = useRef<Viewport>(flow.viewport ?? { x: 0, y: 0, zoom: 1 })
  const animateAbortRef = useRef(false)
  const animateClearRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const animateGenRef = useRef(0)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isFirstRenderRef = useRef(true)
  const [rightPanel, setRightPanel] = useState<'config' | 'logs'>('config')
  const [portSelector, setPortSelector] = useState<{
    nodeId: string
    portType: PortType
  } | null>(null)
  const [edgeInsertTargetId, setEdgeInsertTargetId] = useState<string | null>(null)

  // Sync canvas when switching to a different flow
  useEffect(() => {
    setNodes(flow.nodes as FlowNode[])
    setEdges(flow.edges as FlowEdge[])
    setNodeStatuses({})
    isFirstRenderRef.current = true
  }, [flow.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Ref mantém onSave sempre atualizado sem re-criar o effect (BUG #06)
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave

  // Dispara o auto-save com debounce de 2s (compartilhado entre mudanças de
  // grafo e mudanças de viewport — mover/zoom sozinho também precisa salvar)
  const scheduleAutosave = useCallback(() => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    autoSaveTimerRef.current = setTimeout(() => {
      const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))
      onSaveRef.current(nodes, edges, triggerNodes.map(n => String(n.type)), viewportRef.current).catch(() => {
        toast.error('Erro ao salvar o fluxo automaticamente. Verifique sua conexão.')
      })
    }, 2000)
  }, [nodes, edges])

  // Auto-save quando nodes ou edges mudam
  useEffect(() => {
    // Ignora o render inicial (apenas carregamento do fluxo)
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false
      return
    }
    scheduleAutosave()
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    }
  }, [nodes, edges]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cleanup animation timers on unmount
  useEffect(() => {
    return () => {
      animateAbortRef.current = true
      if (animateClearRef.current) clearTimeout(animateClearRef.current)
    }
  }, [])

  // Cleanup dos timers de debounce de edição de nó (onNodeDataChange, 800ms)
  // no unmount — sem isso, um timer pendente ainda dispara depois de
  // desmontado (usuário navegou pra outra página dentro da janela de
  // 800ms), tentando rodar history.runCommand num componente que já saiu.
  useEffect(() => {
    return () => {
      for (const timer of dataEditTimersRef.current.values()) clearTimeout(timer)
      dataEditTimersRef.current.clear()
      if (arrowMoveTimerRef.current) clearTimeout(arrowMoveTimerRef.current)
    }
  }, [])

  // Node selecionado
  const selectedNode = nodes.find(n => n.selected) ?? null

  const onConnect = useCallback(
    (connection: Connection) => {
      const duplicate = edges.some(
        e =>
          e.source === connection.source &&
          e.sourceHandle === connection.sourceHandle &&
          e.target === connection.target,
      )
      if (duplicate) return
      const newEdge: FlowEdge = {
        id: `edge_${crypto.randomUUID()}`,
        source: connection.source!,
        target: connection.target!,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
      } as FlowEdge
      history.runCommand(createAddEdgeCommand(newEdge, setEdges))
    },
    [edges, setEdges, history],
  )

  const onInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    rfInstanceRef.current = instance
    const saved = flow.viewport
    if (saved && (saved.x !== 0 || saved.y !== 0 || saved.zoom !== 1)) {
      instance.setViewport(saved)
    } else {
      instance.fitView({ padding: 0.2 })
    }
  }, [flow.viewport])

  const onMoveEnd = useCallback((_event: unknown, viewport: Viewport) => {
    viewportRef.current = viewport
    scheduleAutosave()
  }, [scheduleAutosave])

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

      const position = rfInstanceRef.current.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      })

      const newNode: FlowNode = {
        id: `${type}_${crypto.randomUUID()}`,
        type: type as FlowNode['type'],
        position,
        data: getDefaultNodeData(type as FlowNode['type'], resource),
      } as FlowNode

      if (ALIAS_ELIGIBLE_TYPES.has(newNode.type as FlowNode['type'])) {
        newNode.data = { ...newNode.data, alias: generateNodeAlias(newNode.type as FlowNode['type'], resource, nodes) }
      }

      history.runCommand(createAddNodeCommand(newNode, setNodes))
    },
    [nodes, setNodes, history],
  )

  const nodesRef = useRef(nodes)
  nodesRef.current = nodes

  const dataEditBeforeRef = useRef<Map<string, FlowNode['data']>>(new Map())
  // Timer por nó (não compartilhado) — editar o nó A e trocar para o nó B
  // dentro dos 800ms não pode cancelar o flush pendente de A.
  const dataEditTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  // Mesmo padrão de debounce de dataEditTimersRef, aplicado ao movimento por
  // seta do teclado — sem isso, segurar/repetir a seta gera 1 entrada de
  // histórico POR TECLA, esvaziando o limite de 50 entradas muito mais
  // rápido que arrastar com o mouse (que já agrupa por gesto início/fim).
  const arrowMoveBeforeRef = useRef<Map<string, { x: number; y: number }>>(new Map())
  const arrowMoveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clipboardRef = useRef<{ nodes: FlowNode[]; edges: FlowEdge[] } | null>(null)

  const handleCopy = useCallback(() => {
    const selectedNodes = nodes.filter(n => n.selected)
    if (selectedNodes.length === 0) return
    const selectedIds = new Set(selectedNodes.map(n => n.id))
    const internalEdges = edges.filter(e => selectedIds.has(e.source) && selectedIds.has(e.target))
    clipboardRef.current = { nodes: selectedNodes, edges: internalEdges }
  }, [nodes, edges])

  const handlePaste = useCallback(() => {
    const clipboard = clipboardRef.current
    if (!clipboard || clipboard.nodes.length === 0) return

    const idMap = new Map<string, string>()
    const PASTE_OFFSET = 40

    const newNodes: FlowNode[] = clipboard.nodes.map(n => {
      const newId = `${String(n.type)}_${crypto.randomUUID()}`
      idMap.set(n.id, newId)
      return {
        ...n,
        id: newId,
        position: { x: n.position.x + PASTE_OFFSET, y: n.position.y + PASTE_OFFSET },
        selected: true,
        data: { ...n.data },
      } as FlowNode
    })

    const newEdges: FlowEdge[] = clipboard.edges.map(e => ({
      ...e,
      id: `edge_${crypto.randomUUID()}`,
      source: idMap.get(e.source) ?? e.source,
      target: idMap.get(e.target) ?? e.target,
      selected: false,
    } as FlowEdge))

    setNodes(nds => nds.map(n => (n.selected ? { ...n, selected: false } : n)))
    history.runBulkCommand([
      ...newNodes.map(n => createAddNodeCommand(n, setNodes)),
      ...newEdges.map(e => createAddEdgeCommand(e, setEdges)),
    ])
  }, [setNodes, setEdges, history])

  const handleDuplicate = useCallback(() => {
    handleCopy()
    handlePaste()
  }, [handleCopy, handlePaste])

  const onNodeDataChange = useCallback(
    (nodeId: string, newData: Partial<FlowNode['data']>) => {
      if (!dataEditBeforeRef.current.has(nodeId)) {
        const current = nodesRef.current.find(n => n.id === nodeId)
        if (current) dataEditBeforeRef.current.set(nodeId, current.data)
      }

      setNodes(nds =>
        nds.map(n => (n.id === nodeId ? { ...n, data: { ...n.data, ...newData } } : n)),
      )

      const existingTimer = dataEditTimersRef.current.get(nodeId)
      if (existingTimer) clearTimeout(existingTimer)
      dataEditTimersRef.current.set(nodeId, setTimeout(() => {
        dataEditTimersRef.current.delete(nodeId)
        const beforeData = dataEditBeforeRef.current.get(nodeId)
        dataEditBeforeRef.current.delete(nodeId)
        const current = nodesRef.current.find(n => n.id === nodeId)
        if (!beforeData || !current) return
        history.runCommand(
          createUpdateNodeCommand(nodeId, { data: beforeData }, { data: current.data }, setNodes),
          { skipExecute: true },
        )
      }, 800))
    },
    [setNodes, history],
  )

  const handleSave = useCallback(async () => {
    const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))

    if (triggerNodes.length > 1) {
      toast.error('Cada fluxo permite apenas um gatilho. Remova os gatilhos extras antes de salvar.')
      return
    }

    await onSave(nodes, edges, triggerNodes.map(n => String(n.type)), viewportRef.current, true)
  }, [nodes, edges, onSave])

  const handleDeleteSelected = useCallback(() => {
    const selectedIds = new Set(nodes.filter(n => n.selected).map(n => n.id))
    const removedNodes = nodes.filter(n => selectedIds.has(n.id))
    const removedEdges = edges.filter(e => e.selected || selectedIds.has(e.source) || selectedIds.has(e.target))
    if (removedNodes.length === 0 && removedEdges.length === 0) return
    history.runCommand(createRemoveNodesAndEdgesCommand(removedNodes, removedEdges, setNodes, setEdges))
  }, [nodes, edges, setNodes, setEdges, history])

  const handleCut = useCallback(() => {
    handleCopy()
    handleDeleteSelected()
  }, [handleCopy, handleDeleteSelected])

  const animateNodesLog = useCallback(async (nodesLog: FlowNodeLog[]) => {
    animateAbortRef.current = true
    if (animateClearRef.current) clearTimeout(animateClearRef.current)
    animateAbortRef.current = false

    const gen = ++animateGenRef.current

    const acc: Record<string, NodeRunStatus> = {}
    for (const log of nodesLog) {
      if (animateAbortRef.current || animateGenRef.current !== gen) return
      acc[log.node_id] = 'running'
      setNodeStatuses({ ...acc })
      await sleep(600)
      if (animateAbortRef.current || animateGenRef.current !== gen) return
      acc[log.node_id] = log.status
      setNodeStatuses({ ...acc })
      await sleep(200)
    }
    if (!animateAbortRef.current && animateGenRef.current === gen) {
      animateClearRef.current = setTimeout(() => setNodeStatuses({}), 4000)
    }
  }, [])

  const flowRunCtx = useMemo(() => ({ nodeStatuses }), [nodeStatuses])

  const flowValidationCtx = useMemo(() => {
    const nodeIssues: Record<string, string[]> = {}
    for (const node of nodes) {
      nodeIssues[node.id] = getNodeIssues(node, edges, nodes)
    }
    return { nodeIssues }
  }, [nodes, edges])

  const validationIssueCount = useMemo(
    () => validateFlow(nodes, edges).length,
    [nodes, edges],
  )

  const handlePortClick = useCallback((nodeId: string, portType: PortType) => {
    setPortSelector({ nodeId, portType })
  }, [])

  const handlePortNodeSelect = useCallback((provider: string) => {
    if (!portSelector) return
    const { nodeId, portType } = portSelector
    const agentNode = nodes.find((n) => n.id === nodeId)
    if (!agentNode) return

    const PORT_X_OFFSET: Record<PortType, number> = { model: 36, memory: 110, tools: 184 }
    const nodeWidth = 108
    const xOffset = PORT_X_OFFSET[portType]

    let newNodeType: FlowNode['type']
    let newNodeData: FlowNode['data']
    let edgeSourceHandle: string
    let edgeColor: string

    if (portType === 'tools' && provider === 'http') {
      newNodeType = 'http_tool'
      newNodeData = {
        label: 'HTTP Tool',
        payload: {
          tool_name: 'http_request',
          tool_description: 'Realiza uma requisição HTTP externa',
          url: '',
          method: 'GET',
          auth_mode: 'none',
          timeout_sec: 10,
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#06b6d4'
    } else if (portType === 'tools' && provider === 'calculator') {
      newNodeType = 'calculator_tool'
      newNodeData = {
        label: 'Calculadora',
        payload: {
          tool_name: 'calculadora',
          tool_description: 'Avalia expressões matemáticas básicas (+ − × ÷ e parênteses)',
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#eab308'
    } else if (portType === 'tools' && provider === 'knowledge_base') {
      newNodeType = 'knowledge_base_tool'
      newNodeData = {
        label: 'Base de Conhecimento',
        payload: {
          tool_name: 'base_de_conhecimento',
          tool_description: 'Busca informações nos documentos cadastrados da empresa',
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#22c55e'
    } else if (portType === 'tools' && provider === 'mcp') {
      newNodeType = 'mcp_tool'
      newNodeData = {
        label: 'MCP',
        payload: {
          tool_name: 'mcp',
          tool_description: 'Chama uma ferramenta de um servidor MCP externo',
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#8b5cf6'
    } else if (portType === 'memory' && provider === 'simple_memory') {
      newNodeType = 'simple_memory'
      newNodeData = {
        label: 'Memória Simples',
        payload: { window_size: 10 },
      }
      edgeSourceHandle = 'memory-out'
      edgeColor = '#8b5cf6'
    } else {
      newNodeType = 'llm_model'
      newNodeData = {
        label: provider,
        payload: {
          provider,
          credential_id: '',
          model_id: '',
          temperature: 0.7,
          max_tokens: 1000,
          timeout_sec: 30,
        },
      }
      edgeSourceHandle = 'model-out'
      edgeColor = '#3b82f6'
    }

    const newNodeId = `${portType}-${Date.now()}`
    const newNode: FlowNode = {
      id: newNodeId,
      type: newNodeType,
      position: {
        x: agentNode.position.x + xOffset - nodeWidth / 2,
        y: agentNode.position.y + 220,
      },
      data: newNodeData,
    } as FlowNode

    const newEdge: FlowEdge = {
      id: `e-${newNodeId}-${nodeId}`,
      source: newNodeId,
      sourceHandle: edgeSourceHandle,
      target: nodeId,
      targetHandle: portType,
      type: 'default',
      style: { stroke: edgeColor, strokeWidth: 1.5 },
    } as FlowEdge

    history.runBulkCommand([
      createAddNodeCommand(newNode, setNodes),
      createAddEdgeCommand(newEdge, setEdges),
    ])
    setPortSelector(null)
  }, [portSelector, nodes, setNodes, setEdges, history])

  const handleEdgeInsertClick = useCallback((edgeId: string) => {
    setEdgeInsertTargetId(edgeId)
  }, [])

  const handleEdgeInsertSelect = useCallback((type: FlowNode['type'], resource?: string) => {
    const edgeId = edgeInsertTargetId
    setEdgeInsertTargetId(null)
    if (!edgeId) return
    const edge = edges.find(e => e.id === edgeId)
    if (!edge) return
    const sourceNode = nodes.find(n => n.id === edge.source)
    const targetNode = nodes.find(n => n.id === edge.target)
    if (!sourceNode || !targetNode) return

    const NODE_TARGET_HANDLE: Partial<Record<FlowNode['type'], string>> = { ai_agent: 'input' }
    const NODE_SOURCE_HANDLE: Partial<Record<FlowNode['type'], string>> = { ai_agent: 'output' }
    const MULTI_OUTPUT_TYPES = new Set<FlowNode['type']>(['logic_if', 'logic_switch'])

    const newNodeId = `${type}_${crypto.randomUUID()}`
    const newNode: FlowNode = {
      id: newNodeId,
      type,
      position: {
        x: (sourceNode.position.x + targetNode.position.x) / 2,
        y: (sourceNode.position.y + targetNode.position.y) / 2,
      },
      data: getDefaultNodeData(type, resource),
    } as FlowNode

    if (ALIAS_ELIGIBLE_TYPES.has(type)) {
      newNode.data = { ...newNode.data, alias: generateNodeAlias(type, resource, nodes) }
    }

    const edgeToNew: FlowEdge = {
      id: `edge_${crypto.randomUUID()}`,
      source: edge.source,
      sourceHandle: edge.sourceHandle,
      target: newNodeId,
      targetHandle: NODE_TARGET_HANDLE[type],
    } as FlowEdge

    const commands = [
      createRemoveNodesAndEdgesCommand([], [edge], setNodes, setEdges),
      createAddNodeCommand(newNode, setNodes),
      createAddEdgeCommand(edgeToNew, setEdges),
    ]

    if (!MULTI_OUTPUT_TYPES.has(type)) {
      const edgeFromNew: FlowEdge = {
        id: `edge_${crypto.randomUUID()}`,
        source: newNodeId,
        sourceHandle: NODE_SOURCE_HANDLE[type],
        target: edge.target,
        targetHandle: edge.targetHandle,
      } as FlowEdge
      commands.push(createAddEdgeCommand(edgeFromNew, setEdges))
    }

    history.runBulkCommand(commands)
  }, [edgeInsertTargetId, edges, nodes, setNodes, setEdges, history])

  const flowEditorCtx = useMemo(
    () => ({ onPortClick: handlePortClick, onEdgeInsertClick: handleEdgeInsertClick }),
    [handlePortClick, handleEdgeInsertClick],
  )

  return (
    <FlowEditorContext.Provider value={flowEditorCtx}>
    <FlowValidationProvider value={flowValidationCtx}>
    <FlowRunProvider value={flowRunCtx}>
    <div className="flex flex-col h-full">
      <FlowEditorToolbar
        flowName={flow.name}
        enabled={flow.enabled}
        isSaving={isSaving}
        validationIssueCount={validationIssueCount}
        onBack={onBack}
        onSave={handleSave}
        onToggleEnable={onToggleEnable}
        onRun={() => setShowRunModal(true)}
        onOpenHistory={onOpenHistory}
      />

      <div className="flex flex-1 overflow-hidden">
        {/* Paleta de nodes */}
        <FlowNodePalette />

        {/* Canvas */}
        <div ref={reactFlowWrapper} className="flex-1 relative bg-slate-100 dark:bg-slate-950">
          {portSelector && (
            <PortNodeSelectorPanel
              portType={portSelector.portType}
              onSelect={handlePortNodeSelect}
              onClose={() => setPortSelector(null)}
            />
          )}
          {edgeInsertTargetId && (
            <EdgeInsertPanel
              onSelect={handleEdgeInsertSelect}
              onClose={() => setEdgeInsertTargetId(null)}
            />
          )}
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onInit={onInit}
            onMoveEnd={onMoveEnd}
            onNodeDragStart={onNodeDragStart}
            onNodeDragStop={onNodeDragStop}
            onSelectionDragStart={onSelectionDragStart}
            onSelectionDragStop={onSelectionDragStop}
            onDrop={onDrop}
            onDragOver={onDragOver}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            multiSelectionKeyCode="Shift"
            deleteKeyCode={null}
            onKeyDown={e => {
              const tag = (e.target as HTMLElement).tagName.toLowerCase()
              const isTypingTarget = tag === 'input' || tag === 'textarea' || (e.target as HTMLElement).isContentEditable

              if (e.key === 'Backspace' || e.key === 'Delete') {
                if (isTypingTarget) return
                e.preventDefault()
                e.stopPropagation()
                handleDeleteSelected()
                return
              }

              if (!isTypingTarget && e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey) {
                e.preventDefault()
                rfInstanceRef.current?.fitView({ padding: 0.2, duration: 300 })
                return
              }

              if (
                !isTypingTarget &&
                (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')
              ) {
                const selectedNodes = nodes.filter(n => n.selected)
                if (selectedNodes.length > 0) {
                  e.preventDefault()
                  const step = e.shiftKey ? 10 : 1
                  const [dx, dy] =
                    e.key === 'ArrowUp' ? [0, -step]
                    : e.key === 'ArrowDown' ? [0, step]
                    : e.key === 'ArrowLeft' ? [-step, 0]
                    : [step, 0]

                  // Snapshot da posição só na PRIMEIRA tecla da rajada —
                  // teclas seguintes dentro da janela de debounce não
                  // sobrescrevem o "antes" original.
                  for (const n of selectedNodes) {
                    if (!arrowMoveBeforeRef.current.has(n.id)) {
                      arrowMoveBeforeRef.current.set(n.id, { ...n.position })
                    }
                  }

                  setNodes(nds => nds.map(n => {
                    if (!n.selected) return n
                    return { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } }
                  }))

                  if (arrowMoveTimerRef.current) clearTimeout(arrowMoveTimerRef.current)
                  arrowMoveTimerRef.current = setTimeout(() => {
                    arrowMoveTimerRef.current = null
                    const beforeMap = arrowMoveBeforeRef.current
                    arrowMoveBeforeRef.current = new Map()
                    const commands = nodesRef.current
                      .filter(n => beforeMap.has(n.id))
                      .map(n => createUpdateNodeCommand(n.id, { position: beforeMap.get(n.id)! }, { position: n.position }, setNodes))
                    if (commands.length > 0) history.runBulkCommand(commands, { skipExecute: true })
                  }, 400)
                  return
                }
              }

              const isMac = navigator.platform.toUpperCase().includes('MAC')
              const mod = isMac ? e.metaKey : e.ctrlKey
              if (isTypingTarget || !mod) return

              if (e.key.toLowerCase() === 'a') {
                e.preventDefault()
                setNodes(nds => nds.map(n => (n.selected ? n : { ...n, selected: true })))
              } else if (e.key.toLowerCase() === 'z') {
                e.preventDefault()
                if (e.shiftKey) history.redo()
                else history.undo()
              } else if (e.key.toLowerCase() === 'y') {
                e.preventDefault()
                history.redo()
              } else if (e.key.toLowerCase() === 'c') {
                e.preventDefault()
                handleCopy()
              } else if (e.key.toLowerCase() === 'v') {
                e.preventDefault()
                handlePaste()
              } else if (e.key.toLowerCase() === 'x') {
                e.preventDefault()
                handleCut()
              } else if (e.key.toLowerCase() === 'd') {
                e.preventDefault()
                handleDuplicate()
              }
            }}
            defaultEdgeOptions={{
              type: 'default',
              style: { strokeWidth: 2, stroke: theme === 'dark' ? '#64748b' : '#94a3b8' },
            }}
            connectionLineStyle={{ strokeWidth: 2, stroke: NODE_ACCENT.logic_if }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1.5}
              color={theme === 'dark' ? '#475569' : '#cbd5e1'}
            />
            <Controls className="!shadow-md !rounded-lg !border !border-slate-200 dark:!border-slate-700 dark:!bg-slate-900" />
            <MiniMap
              className="!shadow-md !rounded-lg !border !border-slate-200 dark:!border-slate-700 dark:!bg-slate-900"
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
                <div className="bg-white dark:bg-slate-900 rounded-xl shadow-md border border-slate-200 dark:border-slate-700 px-6 py-5 text-center max-w-xs">
                  <p className="text-slate-400 dark:text-slate-500 text-2xl mb-2">⚡</p>
                  <p className="text-slate-600 dark:text-slate-300 font-semibold text-sm">
                    Arraste um gatilho para começar
                  </p>
                  <p className="text-slate-400 dark:text-slate-500 text-xs mt-1">
                    Use a paleta à esquerda para adicionar nodes
                  </p>
                </div>
              </Panel>
            )}
          </ReactFlow>
        </div>

        {/* Painel direito — Config | Logs */}
        <div className="w-72 shrink-0 flex flex-col border-l border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
          {/* Abas */}
          <div className="flex border-b border-slate-200 dark:border-slate-700 shrink-0">
            <button
              type="button"
              onClick={() => setRightPanel('config')}
              className={`flex-1 py-2 text-xs font-medium transition-colors ${
                rightPanel === 'config'
                  ? 'text-slate-800 dark:text-slate-100 border-b-2 border-slate-800 dark:border-slate-100 -mb-px'
                  : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              Configurar
            </button>
            <button
              type="button"
              onClick={() => setRightPanel('logs')}
              className={`flex-1 py-2 text-xs font-medium transition-colors ${
                rightPanel === 'logs'
                  ? 'text-slate-800 dark:text-slate-100 border-b-2 border-slate-800 dark:border-slate-100 -mb-px'
                  : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              Logs
            </button>
          </div>

          {/* Conteúdo */}
          {rightPanel === 'config' ? (
            // Fase 26.4 (ALTO): sem key, o React reaproveita a mesma instância
            // ao trocar de nó selecionado — um campo NÃO-CONTROLADO dentro de
            // um sub-painel (ex.: API key do LlmModelConfigPanel, lido via
            // getElementById) mantém o valor DOM antigo do nó anterior. Digitar
            // a chave OpenAI, clicar no nó Anthropic sem salvar, e clicar em
            // Salvar postava a chave OpenAI pro provider errado. key força
            // remount completo (inputs não-controlados voltam ao valor real
            // do novo nó) a cada troca de seleção.
            <FlowConfigPanel
              key={selectedNode?.id ?? 'none'}
              selectedNode={selectedNode}
              onChangeData={onNodeDataChange}
              nodes={nodes}
              edges={edges}
              flowId={flow.id}
              orgId={flow.org_id}
            />
          ) : (
            <div className="flex-1 overflow-y-auto p-3">
              <FlowRunsLog flowId={flow.id} orgId={flow.org_id} />
            </div>
          )}
        </div>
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
    </FlowValidationProvider>
    </FlowEditorContext.Provider>
  )
}
