import type { FlowNode } from './types'

const DEFAULT_OP: Record<string, string> = {
  lead: 'update_field',
  tag: 'add_to_lead',
  group: 'add_lead',
  campaign: 'start_for_lead',
  whatsapp: 'send_message',
  email: 'send_email',
  http: 'request',
}

export function getDefaultNodeData(type: FlowNode['type'], resource?: string): FlowNode['data'] {
  if (type === 'action') {
    const actionResource = resource || 'lead'
    return { label: 'Ação', resource: actionResource, operation: DEFAULT_OP[actionResource] ?? 'update_field', payload: {} }
  }
  if (type === 'llm_model') {
    return {
      label: 'Modelo de IA',
      payload: {
        provider: '',
        credential_id: '',
        model_id: '',
        temperature: 0.7,
        max_tokens: 1000,
        timeout_sec: 30,
      },
    }
  }
  if (type === 'ai_agent') {
    return {
      label: 'Agente de IA',
      payload: {
        system_prompt: '',
        user_message: '{nome}',
        max_history_turns: 10,
        use_history: false,
      },
    }
  }
  if (type === 'logic_if') {
    return { label: 'IF', field: '', operator: 'eq', value: '' }
  }
  if (type === 'logic_switch') {
    return { label: 'Switch', field: 'status', cases: [{ id: crypto.randomUUID(), value: '', label: 'Caso 1' }] }
  }
  if (type === 'logic_delay') {
    return { label: 'Aguardar', amount: 1, unit: 'hour' }
  }
  if (type === 'simple_memory') {
    return { label: 'Memória', payload: { window_size: 10 } }
  }
  return { label: '' }
}

export const ALIAS_ELIGIBLE_TYPES = new Set<FlowNode['type']>([
  'action', 'logic_if', 'logic_switch', 'logic_delay', 'ai_agent',
])

const ALIAS_PREFIX_BY_RESOURCE: Record<string, string> = {
  lead: 'lead', tag: 'tag', group: 'grupo', campaign: 'campanha',
  whatsapp: 'whats', email: 'email', http: 'http',
}

function aliasPrefix(type: FlowNode['type'], resource: string | undefined): string {
  if (type === 'action') return ALIAS_PREFIX_BY_RESOURCE[resource || 'lead'] ?? 'acao'
  if (type === 'logic_if') return 'if'
  if (type === 'logic_switch') return 'switch'
  if (type === 'logic_delay') return 'aguardar'
  if (type === 'ai_agent') return 'agente'
  return 'no'
}

export function generateNodeAlias(
  type: FlowNode['type'],
  resource: string | undefined,
  existingNodes: FlowNode[],
): string {
  const prefix = aliasPrefix(type, resource)
  const existingAliases = new Set(
    existingNodes.map(n => String((n.data as Record<string, unknown> | undefined)?.alias ?? '')),
  )
  let n = 1
  while (existingAliases.has(`${prefix}${n}`)) n++
  return `${prefix}${n}`
}
