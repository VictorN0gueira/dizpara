import { describe, it, expect } from 'vitest'
import { generateNodeAlias, ALIAS_ELIGIBLE_TYPES } from '../nodeDefaults'
import type { FlowNode } from '../types'

function makeNode(id: string, type: FlowNode['type'], alias?: string): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, alias } } as FlowNode
}

describe('generateNodeAlias', () => {
  it('gera "http1" para a primeira ação HTTP', () => {
    expect(generateNodeAlias('action', 'http', [])).toBe('http1')
  })

  it('incrementa o sufixo quando já existe um alias com o mesmo prefixo', () => {
    const existing = [makeNode('n1', 'action', 'http1')]
    expect(generateNodeAlias('action', 'http', existing)).toBe('http2')
  })

  it('pula sufixos ocupados não sequenciais', () => {
    const existing = [makeNode('n1', 'action', 'http1'), makeNode('n2', 'action', 'http2')]
    expect(generateNodeAlias('action', 'http', existing)).toBe('http3')
  })

  it('usa prefixo "agente" para ai_agent', () => {
    expect(generateNodeAlias('ai_agent', undefined, [])).toBe('agente1')
  })

  it('usa prefixo "if"/"switch"/"aguardar" para nós de lógica', () => {
    expect(generateNodeAlias('logic_if', undefined, [])).toBe('if1')
    expect(generateNodeAlias('logic_switch', undefined, [])).toBe('switch1')
    expect(generateNodeAlias('logic_delay', undefined, [])).toBe('aguardar1')
  })

  it('ALIAS_ELIGIBLE_TYPES exclui triggers e sub-nós de IA', () => {
    expect(ALIAS_ELIGIBLE_TYPES.has('trigger_manual')).toBe(false)
    expect(ALIAS_ELIGIBLE_TYPES.has('llm_model')).toBe(false)
    expect(ALIAS_ELIGIBLE_TYPES.has('http_tool')).toBe(false)
    expect(ALIAS_ELIGIBLE_TYPES.has('simple_memory')).toBe(false)
    expect(ALIAS_ELIGIBLE_TYPES.has('action')).toBe(true)
    expect(ALIAS_ELIGIBLE_TYPES.has('ai_agent')).toBe(true)
  })
})
