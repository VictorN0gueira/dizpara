import type { Command } from './HistoryManager'
import type { FlowNode, FlowEdge } from '../types'

type SetNodes = (updater: (nodes: FlowNode[]) => FlowNode[]) => void
type SetEdges = (updater: (edges: FlowEdge[]) => FlowEdge[]) => void

export function createAddNodeCommand(node: FlowNode, setNodes: SetNodes): Command {
  return {
    execute: () => setNodes(nds => [...nds, node]),
    revert: () => setNodes(nds => nds.filter(n => n.id !== node.id)),
  }
}

export function createAddEdgeCommand(edge: FlowEdge, setEdges: SetEdges): Command {
  return {
    execute: () => setEdges(eds => [...eds, edge]),
    revert: () => setEdges(eds => eds.filter(e => e.id !== edge.id)),
  }
}

export function createRemoveNodesAndEdgesCommand(
  removedNodes: FlowNode[],
  removedEdges: FlowEdge[],
  setNodes: SetNodes,
  setEdges: SetEdges,
): Command {
  const removedNodeIds = new Set(removedNodes.map(n => n.id))
  const removedEdgeIds = new Set(removedEdges.map(e => e.id))
  return {
    execute: () => {
      setNodes(nds => nds.filter(n => !removedNodeIds.has(n.id)))
      setEdges(eds => eds.filter(e => !removedEdgeIds.has(e.id)))
    },
    revert: () => {
      setNodes(nds => [...nds, ...removedNodes])
      setEdges(eds => [...eds, ...removedEdges])
    },
  }
}

export function createUpdateNodeCommand(
  nodeId: string,
  before: Partial<FlowNode>,
  after: Partial<FlowNode>,
  setNodes: SetNodes,
): Command {
  return {
    execute: () => setNodes(nds => nds.map(n => (n.id === nodeId ? { ...n, ...after } : n))),
    revert: () => setNodes(nds => nds.map(n => (n.id === nodeId ? { ...n, ...before } : n))),
  }
}
