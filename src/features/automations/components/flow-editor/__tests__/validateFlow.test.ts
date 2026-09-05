import { describe, it, expect } from 'vitest'
import { validateFlow } from '../validateFlow'
import type { FlowNode, FlowEdge } from '../types'

// ── helpers ──────────────────────────────────────────────────────────────────

function makeNode(
  id: string,
  type: FlowNode['type'],
  data: Record<string, unknown> = {},
): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } } as FlowNode
}

function edge(source: string, target: string): FlowEdge {
  return { id: `${source}->${target}`, source, target } as FlowEdge
}

// ── fluxo mínimo válido ───────────────────────────────────────────────────────

describe('validateFlow — fluxo válido', () => {
  it('não retorna erros para fluxo mínimo (trigger → action)', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_lead_created'),
      makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {}, alias: 'lead1' }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'a1')]
    expect(validateFlow(nodes, edges)).toHaveLength(0)
  })
})

// ── sem trigger ───────────────────────────────────────────────────────────────

describe('validateFlow — sem trigger', () => {
  it('retorna erro quando não há nenhum nó de gatilho', () => {
    const nodes: FlowNode[] = [makeNode('a1', 'action')]
    const edges: FlowEdge[] = []
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.message.includes('gatilho'))).toBe(true)
  })

  it('retorna erro quando trigger existe mas não tem arestas de saída', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_lead_created'),
      makeNode('a1', 'action'),
    ]
    const edges: FlowEdge[] = []
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.message.toLowerCase().includes('conect'))).toBe(true)
  })
})

// ── nó órfão ──────────────────────────────────────────────────────────────────

describe('validateFlow — nós órfãos', () => {
  it('retorna erro para nó sem conexão alguma (não-trigger)', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_lead_created'),
      makeNode('a1', 'action'),   // conectado ao trigger
      makeNode('a2', 'action'),   // órfão
    ]
    const edges: FlowEdge[] = [edge('t1', 'a1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'a2' && i.message.includes('órfão'))).toBe(true)
  })

  it('não marca trigger como órfão (trigger só tem saída)', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('a1', 'action'),
    ]
    const edges: FlowEdge[] = [edge('t1', 'a1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 't1')).toBe(false)
  })
})

// ── campos obrigatórios ───────────────────────────────────────────────────────

describe('validateFlow — http_tool', () => {
  it('retorna erro quando URL está vazia', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('h1', 'http_tool', { payload: { url: '' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'h1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'h1' && i.message.includes('URL'))).toBe(true)
  })

  it('não retorna erro quando URL está preenchida', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('h1', 'http_tool', { payload: { url: 'https://example.com' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'h1')]
    expect(validateFlow(nodes, edges)).toHaveLength(0)
  })
})

describe('validateFlow — logic_if', () => {
  it('retorna erro quando campo ou operador estão vazios', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('if1', 'logic_if', { field: '', operator: '' }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'if1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'if1')).toBe(true)
  })

  it('não retorna erro quando campo e operador estão definidos', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('if1', 'logic_if', { field: 'score', operator: 'gte', value: 50, alias: 'if1' }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'if1')]
    expect(validateFlow(nodes, edges)).toHaveLength(0)
  })
})

describe('validateFlow — logic_switch', () => {
  it('retorna erro quando não há casos configurados', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('sw1', 'logic_switch', { field: 'status', cases: [] }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'sw1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'sw1')).toBe(true)
  })

  it('não retorna erro quando há pelo menos 1 caso', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('sw1', 'logic_switch', {
        field: 'status',
        cases: [{ id: 'c1', value: 'novo', label: 'Novo' }],
        alias: 'switch1',
      }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'sw1')]
    expect(validateFlow(nodes, edges)).toHaveLength(0)
  })
})

describe('validateFlow — ai_agent', () => {
  it('retorna erro quando system_prompt está vazio', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('ai1', 'ai_agent', { payload: { system_prompt: '' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'ai1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'ai1' && i.message.includes('Prompt'))).toBe(true)
  })

  it('não retorna erro quando system_prompt está preenchido e há um llm_model conectado', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'Você é um assistente.', user_message: '{nome}' }, alias: 'agente1' }),
      makeNode('lm1', 'llm_model', { payload: { credential_id: 'cred-1', model_id: 'gpt-4o' } }),
    ]
    const edges: FlowEdge[] = [
      edge('t1', 'ai1'),
      { id: 'lm1->ai1', source: 'lm1', target: 'ai1', targetHandle: 'model' } as FlowEdge,
    ]
    expect(validateFlow(nodes, edges)).toHaveLength(0)
  })

  it('retorna erro quando não há llm_model conectado, mesmo com system_prompt preenchido', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'Você é um assistente.' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'ai1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'ai1' && i.message.includes('Modelo de IA'))).toBe(true)
  })

  it('retorna erro quando user_message está vazio', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('ai1', 'ai_agent', { payload: { system_prompt: 'Você é um assistente.', user_message: '' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'ai1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'ai1' && i.message.includes('Mensagem do usuário'))).toBe(true)
  })
})

describe('validateFlow — llm_model', () => {
  it('retorna erro quando credential_id não está selecionada', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('lm1', 'llm_model', { payload: { credential_id: '' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'lm1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'lm1' && i.message.includes('Credencial'))).toBe(true)
  })

  it('não retorna erro quando credential_id está preenchida', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('lm1', 'llm_model', { payload: { credential_id: 'cred-uuid-123', model_id: 'gpt-4o' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'lm1')]
    expect(validateFlow(nodes, edges)).toHaveLength(0)
  })

  it('retorna erro quando model_id não está selecionado', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),
      makeNode('lm1', 'llm_model', { payload: { credential_id: 'cred-uuid-123', model_id: '' } }),
    ]
    const edges: FlowEdge[] = [edge('t1', 'lm1')]
    const issues = validateFlow(nodes, edges)
    expect(issues.some((i) => i.nodeId === 'lm1' && i.message.includes('Modelo'))).toBe(true)
  })
})

// ── múltiplos erros simultâneos ───────────────────────────────────────────────

describe('validateFlow — múltiplos problemas', () => {
  it('acumula todos os erros de um fluxo mal configurado', () => {
    const nodes: FlowNode[] = [
      makeNode('t1', 'trigger_manual'),          // trigger sem saída
      makeNode('ai1', 'ai_agent', { payload: { system_prompt: '' } }),   // sem prompt + órfão
      makeNode('lm1', 'llm_model', { payload: { credential_id: '' } }),  // sem credencial + órfão
    ]
    const edges: FlowEdge[] = []  // nenhuma aresta
    const issues = validateFlow(nodes, edges)

    // trigger sem saída + ai1 órfão + lm1 órfão + ai1 prompt + lm1 credencial
    expect(issues.length).toBeGreaterThanOrEqual(4)
  })
})
