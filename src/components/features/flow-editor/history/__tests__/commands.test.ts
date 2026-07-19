import { describe, it, expect } from 'vitest'
import {
  createAddNodeCommand,
  createRemoveNodesAndEdgesCommand,
  createAddEdgeCommand,
  createUpdateNodeCommand,
} from '../commands'
import type { FlowNode, FlowEdge } from '../../types'

function makeNode(id: string, position = { x: 0, y: 0 }): FlowNode {
  return { id, type: 'action', position, data: { label: id } } as FlowNode
}

function makeEdge(id: string, source: string, target: string): FlowEdge {
  return { id, source, target } as FlowEdge
}

// Simula useNodesState/useEdgesState: guarda o array atual e aplica updaters funcionais
function makeStateSetter<T>(initial: T[]) {
  let current = initial
  const setter = (updater: (items: T[]) => T[]) => {
    current = updater(current)
  }
  return { setter, get: () => current }
}

describe('createAddNodeCommand', () => {
  it('execute adiciona o node; revert remove pelo id', () => {
    const node = makeNode('n1')
    const { setter, get } = makeStateSetter<FlowNode>([])
    const command = createAddNodeCommand(node, setter)

    command.execute()
    expect(get()).toEqual([node])

    command.revert()
    expect(get()).toEqual([])
  })
})

describe('createAddEdgeCommand', () => {
  it('execute adiciona a edge; revert remove pelo id', () => {
    const edge = makeEdge('e1', 'a', 'b')
    const { setter, get } = makeStateSetter<FlowEdge>([])
    const command = createAddEdgeCommand(edge, setter)

    command.execute()
    expect(get()).toEqual([edge])

    command.revert()
    expect(get()).toEqual([])
  })
})

describe('createRemoveNodesAndEdgesCommand', () => {
  it('execute remove os nodes/edges dados; revert os restaura', () => {
    const n1 = makeNode('n1')
    const n2 = makeNode('n2')
    const e1 = makeEdge('e1', 'n1', 'n2')
    const nodesState = makeStateSetter<FlowNode>([n1, n2])
    const edgesState = makeStateSetter<FlowEdge>([e1])

    const command = createRemoveNodesAndEdgesCommand([n1], [e1], nodesState.setter, edgesState.setter)

    command.execute()
    expect(nodesState.get()).toEqual([n2])
    expect(edgesState.get()).toEqual([])

    command.revert()
    expect(nodesState.get()).toEqual([n2, n1])
    expect(edgesState.get()).toEqual([e1])
  })
})

describe('createUpdateNodeCommand', () => {
  it('execute aplica o "after"; revert restaura o "before"', () => {
    const node = makeNode('n1', { x: 0, y: 0 })
    const { setter, get } = makeStateSetter<FlowNode>([node])

    const command = createUpdateNodeCommand(
      'n1',
      { position: { x: 0, y: 0 } },
      { position: { x: 100, y: 50 } },
      setter,
    )

    command.execute()
    expect(get()[0].position).toEqual({ x: 100, y: 50 })

    command.revert()
    expect(get()[0].position).toEqual({ x: 0, y: 0 })
  })

  it('não afeta nodes com outro id', () => {
    const n1 = makeNode('n1')
    const n2 = makeNode('n2')
    const { setter, get } = makeStateSetter<FlowNode>([n1, n2])

    const command = createUpdateNodeCommand('n1', { data: { label: 'old' } }, { data: { label: 'new' } }, setter)
    command.execute()

    expect(get().find(n => n.id === 'n2')).toEqual(n2)
  })
})
