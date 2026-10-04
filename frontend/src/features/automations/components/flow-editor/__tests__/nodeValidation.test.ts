import { describe, it, expect } from 'vitest'
import { getNodeFieldIssues, getNodeIssues } from '../nodeValidation'
import type { FlowNode, FlowEdge } from '../types'

function makeNode(id: string, type: FlowNode['type'], data: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } } as FlowNode
}

function edge(source: string, target: string): FlowEdge {
  return { id: `${source}->${target}`, source, target } as FlowEdge
}

describe('getNodeFieldIssues — action: whatsapp', () => {
  it('retorna erro quando mensagem e instância estão vazias', () => {
    const node = makeNode('a1', 'action', { resource: 'whatsapp', operation: 'send_message', payload: {} })
    const issues = getNodeFieldIssues(node)
    expect(issues.some(i => i.includes('Mensagem'))).toBe(true)
    expect(issues.some(i => i.includes('Instância'))).toBe(true)
  })

  it('não retorna erro quando mensagem e instância estão preenchidas', () => {
    const node = makeNode('a1', 'action', {
      resource: 'whatsapp', operation: 'send_message',
      payload: { message: 'Olá {nome}', instance_id: 'inst-123' },
    })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })
})

describe('getNodeFieldIssues — action: email', () => {
  it('retorna erro quando config de email ou assunto estão vazios', () => {
    const node = makeNode('a1', 'action', { resource: 'email', operation: 'send_email', payload: {} })
    const issues = getNodeFieldIssues(node)
    expect(issues.some(i => i.includes('email'))).toBe(true)
    expect(issues.some(i => i.includes('Assunto'))).toBe(true)
  })

  it('não retorna erro quando config e assunto estão preenchidos', () => {
    const node = makeNode('a1', 'action', {
      resource: 'email', operation: 'send_email',
      payload: { email_config_id: 'cfg-1', subject: 'Bem-vindo' },
    })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })
})

describe('getNodeFieldIssues — action: lead', () => {
  it('update_field sem campo selecionado retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'update_field', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('Campo do lead'))).toBe(true)
  })

  it('update_field com campo selecionado não retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'update_field', payload: { field: 'name', value: 'x' } })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })

  it('change_status sem status selecionado retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'change_status', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('Status'))).toBe(true)
  })

  it('add_tag sem tag configurada retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_tag', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('Tag'))).toBe(true)
  })

  it('assign_to_group sem grupo selecionado retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'assign_to_group', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('Grupo'))).toBe(true)
  })

  it('add_note, favorite e unfavorite nunca exigem campo extra', () => {
    expect(getNodeFieldIssues(makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {} }))).toHaveLength(0)
    expect(getNodeFieldIssues(makeNode('a2', 'action', { resource: 'lead', operation: 'favorite', payload: {} }))).toHaveLength(0)
  })
})

describe('getNodeFieldIssues — action: tag, group, campaign', () => {
  it('tag create/delete sem nome retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'tag', operation: 'create', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('tag'))).toBe(true)
  })

  // Fase 4b da mega-auditoria: create escreve em payload.name (FlowConfigPanel),
  // não payload.tag — a validação antiga checava o campo errado e bloqueava
  // TODO nó "Criar tag" corretamente preenchido.
  it('tag create com payload.name preenchido não retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'tag', operation: 'create', payload: { name: 'vip' } })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })

  it('tag delete com payload.tag preenchido não retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'tag', operation: 'delete', payload: { tag: 'vip' } })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })

  it('tag add_to_lead/remove_from_lead sem tag configurada retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('a1', 'action', { resource: 'tag', operation: 'add_to_lead', payload: {} })).some(i => i.includes('tag'))).toBe(true)
    expect(getNodeFieldIssues(makeNode('a2', 'action', { resource: 'tag', operation: 'remove_from_lead', payload: {} })).some(i => i.includes('tag'))).toBe(true)
  })

  it('group create sem nome retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'group', operation: 'create', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('grupo'))).toBe(true)
  })

  it('campaign start_for_lead sem campanha selecionada retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'campaign', operation: 'start_for_lead', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('Campanha'))).toBe(true)
  })

  it('campaign pause/resume nunca exigem campo extra', () => {
    expect(getNodeFieldIssues(makeNode('a1', 'action', { resource: 'campaign', operation: 'pause', payload: {} }))).toHaveLength(0)
  })
})

describe('getNodeFieldIssues — action: http', () => {
  it('request sem URL configurada retorna erro', () => {
    const node = makeNode('a1', 'action', { resource: 'http', operation: 'request', payload: {} })
    expect(getNodeFieldIssues(node).some(i => i.includes('URL'))).toBe(true)
  })

  it('request com URL configurada não retorna erro', () => {
    const node = makeNode('a1', 'action', {
      resource: 'http', operation: 'request',
      payload: { url: 'https://example.com', method: 'POST' },
    })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })
})

describe('getNodeFieldIssues — nós não-action (paridade com validateFlow atual)', () => {
  it('http_tool sem URL retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('h1', 'http_tool', { payload: { url: '' } })).some(i => i.includes('URL'))).toBe(true)
  })

  it('logic_if sem campo/operador retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('if1', 'logic_if', { field: '', operator: '' })).length).toBeGreaterThan(0)
  })

  it('logic_switch sem casos retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('sw1', 'logic_switch', { cases: [] })).some(i => i.includes('caso'))).toBe(true)
  })

  it('logic_switch com caso de value vazio retorna erro (nunca casa com dado real)', () => {
    expect(getNodeFieldIssues(makeNode('sw1', 'logic_switch', { cases: [{ id: 'c1', value: '', label: 'Caso 1' }] })).length).toBeGreaterThan(0)
  })

  it('ai_agent sem prompt retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('ai1', 'ai_agent', { payload: { system_prompt: '' } })).some(i => i.includes('Prompt'))).toBe(true)
  })

  it('ai_agent sem user_message retorna erro (backend lança exceção em runtime sem isso)', () => {
    expect(getNodeFieldIssues(makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'x', user_message: '' } })).some(i => i.includes('usuário'))).toBe(true)
  })

  it('llm_model sem credencial retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('lm1', 'llm_model', { payload: { credential_id: '' } })).some(i => i.includes('Credencial'))).toBe(true)
  })

  it('llm_model sem model_id retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('lm1', 'llm_model', { payload: { credential_id: 'c1', model_id: '' } })).some(i => i.includes('Modelo'))).toBe(true)
  })

  it('mcp_tool sem servidor ou ferramenta selecionada retorna erro', () => {
    const issues = getNodeFieldIssues(makeNode('mcp1', 'mcp_tool', { payload: {} }))
    expect(issues.some(i => i.includes('Servidor MCP'))).toBe(true)
    expect(issues.some(i => i.includes('Ferramenta MCP'))).toBe(true)
  })

  it('mcp_tool com servidor e ferramenta selecionados não retorna erro', () => {
    const node = makeNode('mcp1', 'mcp_tool', { payload: { mcp_server_id: 'srv-1', mcp_tool_name: 'search' } })
    expect(getNodeFieldIssues(node)).toHaveLength(0)
  })

  it('knowledge_base_tool sem credencial selecionada retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('kb1', 'knowledge_base_tool', { payload: {} })).some(i => i.includes('base de conhecimento'))).toBe(true)
  })
})

describe('getNodeIssues — conectividade', () => {
  it('trigger sem edge de saída retorna erro de conexão, mesmo com campos válidos', () => {
    const node = makeNode('t1', 'trigger_manual')
    expect(getNodeIssues(node, []).some(i => i.toLowerCase().includes('conect'))).toBe(true)
  })

  it('trigger com edge de saída não retorna erro de conexão', () => {
    const node = makeNode('t1', 'trigger_manual')
    expect(getNodeIssues(node, [edge('t1', 'a1')])).toHaveLength(0)
  })

  it('nó não-trigger sem nenhuma edge retorna erro de órfão', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {} })
    expect(getNodeIssues(node, []).some(i => i.includes('órfão'))).toBe(true)
  })

  it('nó não-trigger conectado não retorna erro de órfão', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {}, alias: 'lead1' })
    expect(getNodeIssues(node, [edge('t1', 'a1')])).toHaveLength(0)
  })
})

// Fase 26.5 (ALTO): generateNodeAlias só garante unicidade na CRIAÇÃO —
// nada impedia apagar o apelido depois (token {no:alias.campo} vira
// literal, sem pendência visível) ou renomear pra um já usado por outro nó.
describe('getNodeIssues — alias (Fase 26.5)', () => {
  it('nó elegível a alias sem apelido retorna issue', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {} })
    expect(getNodeIssues(node, [edge('t1', 'a1')]).some(i => i.toLowerCase().includes('apelido'))).toBe(true)
  })

  it('nó elegível a alias com apelido único não retorna issue de alias', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {}, alias: 'lead1' })
    const other = makeNode('a2', 'action', { resource: 'lead', operation: 'add_note', payload: {}, alias: 'lead2' })
    expect(getNodeIssues(node, [edge('t1', 'a1')], [node, other]).some(i => i.toLowerCase().includes('apelido'))).toBe(false)
  })

  it('dois nós com o mesmo apelido retornam issue de duplicidade em ambos', () => {
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {}, alias: 'lead1' })
    const other = makeNode('a2', 'action', { resource: 'lead', operation: 'add_note', payload: {}, alias: 'lead1' })
    expect(getNodeIssues(node, [edge('t1', 'a1')], [node, other]).some(i => i.toLowerCase().includes('duplicado'))).toBe(true)
  })

  it('nó não elegível a alias (ex.: trigger) nunca retorna issue de alias', () => {
    const node = makeNode('t1', 'trigger_manual')
    expect(getNodeIssues(node, [edge('t1', 'a1')]).some(i => i.toLowerCase().includes('apelido'))).toBe(false)
  })
})

describe('getNodeIssues — ai_agent exige llm_model conectado', () => {
  it('ai_agent sem nenhuma edge no handle "model" retorna erro', () => {
    const aiNode = makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'Você é um assistente.' } })
    const edges: FlowEdge[] = [{ id: 't1->ai1', source: 't1', target: 'ai1' } as FlowEdge]
    expect(getNodeIssues(aiNode, edges, [makeNode('t1', 'trigger_manual'), aiNode]).some(i => i.includes('Modelo de IA'))).toBe(true)
  })

  it('ai_agent com edge no handle "model" apontando pra nó que não é llm_model retorna erro', () => {
    const aiNode = makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'Você é um assistente.' } })
    const notModelNode = makeNode('h1', 'http_tool', { payload: { url: 'https://example.com' } })
    const edges: FlowEdge[] = [{ id: 'h1->ai1', source: 'h1', target: 'ai1', targetHandle: 'model' } as FlowEdge]
    expect(getNodeIssues(aiNode, edges, [notModelNode, aiNode]).some(i => i.includes('Modelo de IA'))).toBe(true)
  })

  it('ai_agent com llm_model conectado no handle "model" não retorna erro de modelo', () => {
    const aiNode = makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'Você é um assistente.' } })
    const modelNode = makeNode('lm1', 'llm_model', { payload: { credential_id: 'cred-1' } })
    const edges: FlowEdge[] = [{ id: 'lm1->ai1', source: 'lm1', target: 'ai1', targetHandle: 'model' } as FlowEdge]
    expect(getNodeIssues(aiNode, edges, [modelNode, aiNode]).some(i => i.includes('Modelo de IA'))).toBe(false)
  })
})
