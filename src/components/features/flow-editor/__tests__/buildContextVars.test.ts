import { describe, it, expect } from 'vitest'
import { getUpstreamNodes, buildContextVars } from '../FlowConfigPanel'
import type { FlowNode, FlowEdge } from '../types'

function node(id: string, type: FlowNode['type'], alias?: string): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, alias } } as FlowNode
}
function edge(source: string, target: string): FlowEdge {
  return { id: `${source}->${target}`, source, target } as FlowEdge
}

describe('getUpstreamNodes', () => {
  it('retorna nós a montante transitivamente (não só o predecessor direto)', () => {
    const nodes = [node('t1', 'trigger_manual'), node('h1', 'action', 'http1'), node('a1', 'ai_agent', 'agente1')]
    const edges = [edge('t1', 'h1'), edge('h1', 'a1')]
    const upstream = getUpstreamNodes('a1', nodes, edges)
    expect(upstream.map(n => n.id).sort()).toEqual(['h1', 't1'])
  })

  it('nó sem predecessores retorna lista vazia', () => {
    const nodes = [node('t1', 'trigger_manual')]
    expect(getUpstreamNodes('t1', nodes, [])).toEqual([])
  })
})

describe('buildContextVars', () => {
  it('inclui tokens {no:alias.campo} para ação HTTP a montante', () => {
    const nodes = [node('t1', 'trigger_manual'), node('h1', 'action', 'http1')]
    const edges = [edge('t1', 'h1')]
    const vars = buildContextVars('h1', nodes, edges)
    expect(vars.some(v => v.token === '{no:http1.status}')).toBe(false) // h1 é o próprio nó, não está a montante dele mesmo
  })

  it('nó a jusante de uma ação HTTP ganha o token de status e body', () => {
    const nodes = [node('t1', 'trigger_manual'), node('h1', 'action', 'http1'), node('w1', 'action', 'whats1')]
    // h1 é uma ação do tipo HTTP: o brief original omite `resource` no helper `node()`,
    // mas buildContextVars só gera {status}/{body} para resource === 'http' (ver actionOutputFields) —
    // sem isso o teste não reflete o cenário que descreve. Ver desvio documentado no relatório da tarefa.
    nodes[1].data = { ...nodes[1].data, resource: 'http' }
    const edges = [edge('t1', 'h1'), edge('h1', 'w1')]
    const vars = buildContextVars('w1', nodes, edges)
    expect(vars.some(v => v.token === '{no:http1.status}')).toBe(true)
    expect(vars.some(v => v.token === '{no:http1.body}')).toBe(true)
  })

  it('nó a jusante de um agente de IA ganha o token de ai_response e mantém os LEAD_VARS/AI_VARS fixos', () => {
    const nodes = [node('t1', 'trigger_manual'), node('a1', 'ai_agent', 'agente1'), node('w1', 'action', 'whats1')]
    const edges = [edge('t1', 'a1'), edge('a1', 'w1')]
    const vars = buildContextVars('w1', nodes, edges)
    expect(vars.some(v => v.token === '{no:agente1.ai_response}')).toBe(true)
    expect(vars.some(v => v.token === '{ai_response}')).toBe(true) // token fixo antigo continua presente
  })

  it('nó sem alias (ex.: nó de lógica, se ainda não editado) não gera token quebrado', () => {
    const nodes = [node('t1', 'trigger_manual'), node('if1', 'logic_if'), node('w1', 'action', 'whats1')]
    nodes[1].data = { label: 'if1' } // sem alias
    const edges = [edge('t1', 'if1'), edge('if1', 'w1')]
    const vars = buildContextVars('w1', nodes, edges)
    expect(vars.every(v => !v.token.includes('{no:undefined') && !v.token.includes('{no:.'))).toBe(true)
  })
})
