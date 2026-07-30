import type { FlowNode, FlowEdge } from './types'
import { getNodeIssues } from './nodeValidation'

export interface ValidationIssue {
  nodeId: string
  nodeLabel: string
  message: string
}

export function validateFlow(nodes: FlowNode[], edges: FlowEdge[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  const getLabel = (node: FlowNode): string =>
    String((node.data as { label?: string })?.label ?? node.type ?? 'Node')

  const triggerNodes = nodes.filter(
    (n) => typeof n.type === 'string' && n.type.startsWith('trigger_'),
  )
  if (triggerNodes.length === 0) {
    issues.push({ nodeId: '', nodeLabel: 'Fluxo', message: 'Nenhum nó de gatilho no fluxo' })
  }

  for (const node of nodes) {
    const label = getLabel(node)
    for (const message of getNodeIssues(node, edges, nodes)) {
      issues.push({ nodeId: node.id, nodeLabel: label, message })
    }
  }

  return issues
}
