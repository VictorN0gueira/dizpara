import type { FlowNode, FlowEdge } from './types'

export interface ValidationIssue {
  nodeId: string
  nodeLabel: string
  message: string
}

export function validateFlow(nodes: FlowNode[], edges: FlowEdge[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  const getLabel = (node: FlowNode): string =>
    String((node.data as { label?: string })?.label ?? node.type ?? 'Node')

  // 1. Pelo menos um trigger com borda de saída
  const triggerNodes = nodes.filter(
    (n) => typeof n.type === 'string' && n.type.startsWith('trigger_'),
  )
  if (triggerNodes.length === 0) {
    issues.push({ nodeId: '', nodeLabel: 'Fluxo', message: 'Nenhum nó de gatilho no fluxo' })
  } else {
    const anyConnected = triggerNodes.some((t) => edges.some((e) => e.source === t.id))
    if (!anyConnected) {
      issues.push({
        nodeId: triggerNodes[0].id,
        nodeLabel: getLabel(triggerNodes[0]),
        message: 'Gatilho não está conectado a nenhum nó',
      })
    }
  }

  // 2. Nós órfãos (sem nenhuma aresta, exceto triggers — eles não têm entrada)
  const nonTriggers = nodes.filter(
    (n) => !(typeof n.type === 'string' && n.type.startsWith('trigger_')),
  )
  for (const node of nonTriggers) {
    const connected = edges.some((e) => e.source === node.id || e.target === node.id)
    if (!connected) {
      issues.push({
        nodeId: node.id,
        nodeLabel: getLabel(node),
        message: 'Nó sem conexões (órfão)',
      })
    }
  }

  // 3. Campos obrigatórios por tipo de nó
  for (const node of nodes) {
    const data = node.data as Record<string, unknown>
    const payload = data?.payload as Record<string, unknown> | undefined
    const label = getLabel(node)

    if (node.type === 'http_tool') {
      const url = String(payload?.url ?? '').trim()
      if (!url) {
        issues.push({ nodeId: node.id, nodeLabel: label, message: 'URL não configurada' })
      }
    }

    if (node.type === 'logic_if') {
      const field = String(data?.field ?? '').trim()
      const operator = String(data?.operator ?? '').trim()
      if (!field || !operator) {
        issues.push({
          nodeId: node.id,
          nodeLabel: label,
          message: 'Campo ou operador da condição não definidos',
        })
      }
    }

    if (node.type === 'logic_switch') {
      const cases = data?.cases as unknown[]
      if (!cases || cases.length === 0) {
        issues.push({ nodeId: node.id, nodeLabel: label, message: 'Nenhum caso configurado' })
      }
    }

    if (node.type === 'ai_agent') {
      const systemPrompt = String(payload?.system_prompt ?? '').trim()
      if (!systemPrompt) {
        issues.push({ nodeId: node.id, nodeLabel: label, message: 'Prompt de sistema vazio' })
      }
    }

    if (node.type === 'llm_model') {
      const credentialId = String(payload?.credential_id ?? '').trim()
      if (!credentialId) {
        issues.push({ nodeId: node.id, nodeLabel: label, message: 'Credencial não selecionada' })
      }
    }
  }

  return issues
}
