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
