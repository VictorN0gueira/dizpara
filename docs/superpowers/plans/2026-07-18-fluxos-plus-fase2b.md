# Fluxos Plus — Fase 2b: Undo/redo por Command Pattern + copy/paste Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao editor undo/redo real (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y) cobrindo todas as mutações do grafo (adicionar/remover nó, conectar/desconectar, mover, editar configuração), e copy/paste/duplicar (Ctrl+C/V/X/D) com seleção múltipla — via Command Pattern, não snapshots do grafo inteiro (decisão do spec após pesquisa do padrão real do n8n).

**Architecture:** Uma `HistoryManager` pura (sem React) mantém pilhas `undoStack`/`redoStack` de `Command` (`{execute, revert}`); `useFlowHistory()` é um hook fino que só garante uma instância por sessão do editor. Cada mutação do grafo em `FlowEditor.tsx` — hoje uma chamada direta a `setNodes`/`setEdges` — passa a criar um `Command` (via fábricas em `commands.ts`) e rodá-lo através de `history.runCommand(...)`, em vez de mutar o estado diretamente. `BulkCommand` agrupa várias mutações relacionadas (ex.: deletar seleção com vários nós+edges, colar múltiplos nós) num único passo de undo.

**Tech Stack:** React 18 + TypeScript, `@xyflow/react` v12.11, Vitest.

## Global Constraints

- Não adicionar nenhum tipo de nó novo.
- Framework de teste: Vitest (`npm run test` = `vitest run`). Não há eslint configurado (`npm run lint` não roda).
- **`npm run build` (roda `tsc -b && vite build`) é a verificação de tipos autoritativa** — `npx tsc --noEmit` sozinho já demonstrou nesta feature não pegar tudo que `tsc -b` pega. Rode sempre os três: `npx tsc --noEmit && npm run test && npm run build`.
- Limite de histórico: 50 comandos (constante `HISTORY_LIMIT = 50`).
- Fora do escopo desta fase (ficam para a Fase 2c): validação (já feito na Fase 2a), inserir nó no meio de uma conexão, atalhos adicionais (Ctrl+A, fit view, nudge por seta).
- Os 108 testes existentes devem continuar passando sem alteração.

---

## Task 1: `HistoryManager` — pilhas de undo/redo com Command Pattern (lógica pura, sem React)

**Files:**
- Create: `src/components/features/flow-editor/history/HistoryManager.ts`
- Test: `src/components/features/flow-editor/history/__tests__/HistoryManager.test.ts`

**Interfaces:**
- Produces: `interface Command { execute: () => void; revert: () => void }`; `createBulkCommand(commands: Command[]): Command`; `class HistoryManager` com métodos `runCommand(command: Command, options?: { skipExecute?: boolean }): void`, `runBulkCommand(commands: Command[]): void`, `undo(): void`, `redo(): void`, e getters `canUndo: boolean` / `canRedo: boolean`. Consumido por: Task 2 (`useFlowHistory`), que por sua vez é consumido pelas Tasks 3, 4 e 5.

- [ ] **Step 1: Escrever os testes**

Crie `src/components/features/flow-editor/history/__tests__/HistoryManager.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { HistoryManager, createBulkCommand, type Command } from '../HistoryManager'

function fakeCommand(): { command: Command; log: string[] } {
  const log: string[] = []
  const command: Command = {
    execute: () => log.push('execute'),
    revert: () => log.push('revert'),
  }
  return { command, log }
}

describe('HistoryManager — runCommand/undo/redo', () => {
  it('runCommand executa o comando imediatamente', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command)
    expect(log).toEqual(['execute'])
  })

  it('undo chama revert do último comando rodado', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command)
    history.undo()
    expect(log).toEqual(['execute', 'revert'])
  })

  it('redo chama execute novamente após um undo', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command)
    history.undo()
    history.redo()
    expect(log).toEqual(['execute', 'revert', 'execute'])
  })

  it('undo sem nada no histórico não faz nada (sem erro)', () => {
    const history = new HistoryManager()
    expect(() => history.undo()).not.toThrow()
  })

  it('redo sem nada para refazer não faz nada (sem erro)', () => {
    const history = new HistoryManager()
    expect(() => history.redo()).not.toThrow()
  })

  it('rodar um novo comando limpa a pilha de redo', () => {
    const history = new HistoryManager()
    const a = fakeCommand()
    const b = fakeCommand()
    history.runCommand(a.command)
    history.undo()
    history.runCommand(b.command)
    history.redo() // não deve refazer 'a', pois a pilha de redo foi limpa
    expect(a.log).toEqual(['execute', 'revert'])
  })

  it('undo/redo múltiplos respeitam a ordem LIFO', () => {
    const history = new HistoryManager()
    const a = fakeCommand()
    const b = fakeCommand()
    history.runCommand(a.command)
    history.runCommand(b.command)
    history.undo() // desfaz b
    history.undo() // desfaz a
    expect(a.log).toEqual(['execute', 'revert'])
    expect(b.log).toEqual(['execute', 'revert'])
  })

  it('canUndo/canRedo refletem o estado das pilhas', () => {
    const history = new HistoryManager()
    expect(history.canUndo).toBe(false)
    expect(history.canRedo).toBe(false)
    const { command } = fakeCommand()
    history.runCommand(command)
    expect(history.canUndo).toBe(true)
    expect(history.canRedo).toBe(false)
    history.undo()
    expect(history.canUndo).toBe(false)
    expect(history.canRedo).toBe(true)
  })

  it('runCommand com skipExecute não chama execute mas empilha para undo', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command, { skipExecute: true })
    expect(log).toEqual([])
    history.undo()
    expect(log).toEqual(['revert'])
  })

  it('respeita o limite de histórico (mais antigo cai fora)', () => {
    const history = new HistoryManager()
    const commands = Array.from({ length: 51 }, () => fakeCommand())
    for (const { command } of commands) history.runCommand(command)
    // desfaz os 50 mais recentes possíveis
    for (let i = 0; i < 50; i++) history.undo()
    // o comando mais antigo (índice 0) não deveria ter sido desfeito — saiu do histórico
    expect(commands[0].log).toEqual(['execute'])
    // o comando no índice 1 (agora o mais antigo dentro do limite) deve ter sido desfeito
    expect(commands[1].log).toEqual(['execute', 'revert'])
    expect(history.canUndo).toBe(false)
  })
})

describe('createBulkCommand', () => {
  it('execute roda todos os comandos em ordem', () => {
    const order: string[] = []
    const commands: Command[] = [
      { execute: () => order.push('a'), revert: () => {} },
      { execute: () => order.push('b'), revert: () => {} },
    ]
    createBulkCommand(commands).execute()
    expect(order).toEqual(['a', 'b'])
  })

  it('revert roda todos os comandos em ordem REVERSA', () => {
    const order: string[] = []
    const commands: Command[] = [
      { execute: () => {}, revert: () => order.push('a') },
      { execute: () => {}, revert: () => order.push('b') },
    ]
    createBulkCommand(commands).revert()
    expect(order).toEqual(['b', 'a'])
  })

  it('funciona através do HistoryManager como um único passo de undo', () => {
    const history = new HistoryManager()
    const order: string[] = []
    history.runBulkCommand([
      { execute: () => order.push('exec-a'), revert: () => order.push('revert-a') },
      { execute: () => order.push('exec-b'), revert: () => order.push('revert-b') },
    ])
    expect(order).toEqual(['exec-a', 'exec-b'])
    history.undo()
    expect(order).toEqual(['exec-a', 'exec-b', 'revert-b', 'revert-a'])
    expect(history.canUndo).toBe(false)
  })

  it('runBulkCommand com array vazio não faz nada', () => {
    const history = new HistoryManager()
    history.runBulkCommand([])
    expect(history.canUndo).toBe(false)
  })
})
```

- [ ] **Step 2: Rodar os testes para confirmar que falham (arquivo `HistoryManager.ts` não existe)**

Run: `npx vitest run src/components/features/flow-editor/history/__tests__/HistoryManager.test.ts`
Expected: FAIL — `Cannot find module '../HistoryManager'`.

- [ ] **Step 3: Criar `HistoryManager.ts`**

Crie `src/components/features/flow-editor/history/HistoryManager.ts`:

```typescript
export interface Command {
  execute: () => void
  revert: () => void
}

export function createBulkCommand(commands: Command[]): Command {
  return {
    execute: () => {
      for (const c of commands) c.execute()
    },
    revert: () => {
      for (let i = commands.length - 1; i >= 0; i--) commands[i].revert()
    },
  }
}

const HISTORY_LIMIT = 50

export class HistoryManager {
  private undoStack: Command[] = []
  private redoStack: Command[] = []

  runCommand(command: Command, options?: { skipExecute?: boolean }): void {
    if (!options?.skipExecute) command.execute()
    this.undoStack.push(command)
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift()
    this.redoStack = []
  }

  runBulkCommand(commands: Command[]): void {
    if (commands.length === 0) return
    this.runCommand(createBulkCommand(commands))
  }

  undo(): void {
    const command = this.undoStack.pop()
    if (!command) return
    command.revert()
    this.redoStack.push(command)
  }

  redo(): void {
    const command = this.redoStack.pop()
    if (!command) return
    command.execute()
    this.undoStack.push(command)
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }
}
```

- [ ] **Step 4: Rodar os testes — devem passar**

Run: `npx vitest run src/components/features/flow-editor/history/__tests__/HistoryManager.test.ts`
Expected: PASS em todos os 14 testes.

- [ ] **Step 5: Verificação completa e commit**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

```bash
git add src/components/features/flow-editor/history/HistoryManager.ts src/components/features/flow-editor/history/__tests__/HistoryManager.test.ts
git commit -m "feat(fluxos-plus): HistoryManager com Command Pattern para undo/redo"
```

---

## Task 2: Fábricas de comandos de grafo (`commands.ts`) + `useFlowHistory` hook

**Files:**
- Create: `src/components/features/flow-editor/history/commands.ts`
- Test: `src/components/features/flow-editor/history/__tests__/commands.test.ts`
- Create: `src/components/features/flow-editor/history/useFlowHistory.ts`

**Interfaces:**
- Consumes: `Command` de `./HistoryManager` (Task 1); `FlowNode`, `FlowEdge` de `../types`.
- Produces: `createAddNodeCommand(node, setNodes)`, `createRemoveNodesAndEdgesCommand(removedNodes, removedEdges, setNodes, setEdges)`, `createAddEdgeCommand(edge, setEdges)`, `createUpdateNodeCommand(nodeId, before, after, setNodes)` — todas em `commands.ts`, todas retornando `Command`. `useFlowHistory(): HistoryManager` em `useFlowHistory.ts`. Consumidos pelas Tasks 3, 4 e 5 em `FlowEditor.tsx`.

- [ ] **Step 1: Escrever os testes das fábricas de comando**

Crie `src/components/features/flow-editor/history/__tests__/commands.test.ts`:

```typescript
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
```

- [ ] **Step 2: Rodar os testes para confirmar que falham**

Run: `npx vitest run src/components/features/flow-editor/history/__tests__/commands.test.ts`
Expected: FAIL — `Cannot find module '../commands'`.

- [ ] **Step 3: Criar `commands.ts`**

Crie `src/components/features/flow-editor/history/commands.ts`:

```typescript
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
```

- [ ] **Step 4: Rodar os testes — devem passar**

Run: `npx vitest run src/components/features/flow-editor/history/__tests__/commands.test.ts`
Expected: PASS em todos.

- [ ] **Step 5: Criar `useFlowHistory.ts`**

Crie `src/components/features/flow-editor/history/useFlowHistory.ts`:

```typescript
import { useRef } from 'react'
import { HistoryManager } from './HistoryManager'

export function useFlowHistory(): HistoryManager {
  const managerRef = useRef<HistoryManager | null>(null)
  if (!managerRef.current) managerRef.current = new HistoryManager()
  return managerRef.current
}
```

- [ ] **Step 6: Verificação completa e commit**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

```bash
git add src/components/features/flow-editor/history/commands.ts src/components/features/flow-editor/history/__tests__/commands.test.ts src/components/features/flow-editor/history/useFlowHistory.ts
git commit -m "feat(fluxos-plus): fabricas de comandos de grafo e hook useFlowHistory"
```

---

## Task 3: Wire ADD/DELETE (nós e edges) via history + atalhos Ctrl+Z/Shift+Z/Y

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

**Interfaces:**
- Consumes: `useFlowHistory` de `./history/useFlowHistory`; `createAddNodeCommand`, `createAddEdgeCommand`, `createRemoveNodesAndEdgesCommand` de `./history/commands` (Task 2).
- Produces: nenhuma interface nova exportada — mudança interna de `FlowEditor`.

- [ ] **Step 1: Importar o hook e as fábricas de comando**

Em `src/components/features/flow-editor/FlowEditor.tsx`, adicione ao final do bloco de imports (após a linha `import { validateFlow } from './validateFlow'`):

```typescript
import { useFlowHistory } from './history/useFlowHistory'
import { createAddNodeCommand, createAddEdgeCommand, createRemoveNodesAndEdgesCommand } from './history/commands'
```

Logo após a linha `const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(flow.nodes as FlowNode[])` e `const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(flow.edges as FlowEdge[])`, adicione:

```typescript
  const history = useFlowHistory()
```

- [ ] **Step 2: `onConnect` passa a criar a edge explicitamente e rodar via `history`**

O `onConnect` hoje é:

```typescript
  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges(eds => {
        const duplicate = eds.some(
          e =>
            e.source === connection.source &&
            e.sourceHandle === connection.sourceHandle &&
            e.target === connection.target,
        )
        if (duplicate) return eds
        return addEdge({ ...connection }, eds)
      })
    },
    [setEdges],
  )
```

Troque para:

```typescript
  const onConnect = useCallback(
    (connection: Connection) => {
      const duplicate = edges.some(
        e =>
          e.source === connection.source &&
          e.sourceHandle === connection.sourceHandle &&
          e.target === connection.target,
      )
      if (duplicate) return
      const newEdge: FlowEdge = {
        id: `edge_${crypto.randomUUID()}`,
        source: connection.source!,
        target: connection.target!,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
      } as FlowEdge
      history.runCommand(createAddEdgeCommand(newEdge, setEdges))
    },
    [edges, setEdges, history],
  )
```

(O import `addEdge` de `@xyflow/react`, linha 8 do bloco de imports, fica agora sem uso neste arquivo — remova `addEdge,` da lista de imports de `@xyflow/react`.)

- [ ] **Step 3: `onDrop` roda a criação do node via `history`**

Ao final de `onDrop`, a linha hoje é:

```typescript
      setNodes(nds => [...nds, newNode])
    },
    [setNodes],
  )
```

Troque para:

```typescript
      history.runCommand(createAddNodeCommand(newNode, setNodes))
    },
    [setNodes, history],
  )
```

- [ ] **Step 4: `handleDeleteSelected` captura o que será removido e roda via `history`**

`handleDeleteSelected` hoje é:

```typescript
  const handleDeleteSelected = useCallback(() => {
    const selectedIds = new Set(nodes.filter(n => n.selected).map(n => n.id))
    setNodes(nds => nds.filter(n => !n.selected))
    setEdges(eds => eds.filter(e => !e.selected && !selectedIds.has(e.source) && !selectedIds.has(e.target)))
  }, [nodes, setNodes, setEdges])
```

Troque para:

```typescript
  const handleDeleteSelected = useCallback(() => {
    const selectedIds = new Set(nodes.filter(n => n.selected).map(n => n.id))
    const removedNodes = nodes.filter(n => selectedIds.has(n.id))
    const removedEdges = edges.filter(e => e.selected || selectedIds.has(e.source) || selectedIds.has(e.target))
    if (removedNodes.length === 0 && removedEdges.length === 0) return
    history.runCommand(createRemoveNodesAndEdgesCommand(removedNodes, removedEdges, setNodes, setEdges))
  }, [nodes, edges, setNodes, setEdges, history])
```

- [ ] **Step 5: `handlePortNodeSelect` (criar sub-nó de IA + edge) roda como um único passo de undo**

Ao final de `handlePortNodeSelect`, hoje:

```typescript
    setNodes((nds) => [...nds, newNode])
    setEdges((eds) => [...eds, newEdge])
    setPortSelector(null)
  }, [portSelector, nodes, setNodes, setEdges])
```

Troque para:

```typescript
    history.runBulkCommand([
      createAddNodeCommand(newNode, setNodes),
      createAddEdgeCommand(newEdge, setEdges),
    ])
    setPortSelector(null)
  }, [portSelector, nodes, setNodes, setEdges, history])
```

- [ ] **Step 6: Atalhos Ctrl+Z (undo), Ctrl+Shift+Z e Ctrl+Y (redo)**

O `onKeyDown` do `<ReactFlow>` hoje é:

```typescript
            onKeyDown={e => {
              if (e.key === 'Backspace') {
                const tag = (e.target as HTMLElement).tagName.toLowerCase()
                if (tag === 'input' || tag === 'textarea' || (e.target as HTMLElement).isContentEditable) return
                e.preventDefault()
                e.stopPropagation()
                handleDeleteSelected()
              }
            }}
```

Troque para:

```typescript
            onKeyDown={e => {
              const tag = (e.target as HTMLElement).tagName.toLowerCase()
              const isTypingTarget = tag === 'input' || tag === 'textarea' || (e.target as HTMLElement).isContentEditable

              if (e.key === 'Backspace') {
                if (isTypingTarget) return
                e.preventDefault()
                e.stopPropagation()
                handleDeleteSelected()
                return
              }

              const isMac = navigator.platform.toUpperCase().includes('MAC')
              const mod = isMac ? e.metaKey : e.ctrlKey
              if (isTypingTarget || !mod) return

              if (e.key.toLowerCase() === 'z') {
                e.preventDefault()
                if (e.shiftKey) history.redo()
                else history.undo()
              } else if (e.key.toLowerCase() === 'y') {
                e.preventDefault()
                history.redo()
              }
            }}
```

- [ ] **Step 7: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 8: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo, arraste um novo nó de ação para o canvas, conecte-o a um gatilho, aperte Ctrl+Z duas vezes.
Expected: a conexão some primeiro, depois o nó some; Ctrl+Shift+Z (ou Ctrl+Y) traz de volta o nó, depois a conexão. Selecionar um nó e apertar Delete/Backspace + Ctrl+Z também restaura o nó (e suas conexões) num único passo.

- [ ] **Step 9: Commit**

```bash
git add src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): undo/redo para adicionar/remover nos e conexoes"
```

---

## Task 4: Undo/redo para mover nós e editar configuração (debounced)

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

**Interfaces:**
- Consumes: `createUpdateNodeCommand` de `./history/commands` (Task 2).
- Produces: nenhuma interface nova.

- [ ] **Step 1: Capturar posição inicial no drag e registrar o comando no fim do drag**

Adicione, logo após a definição do `history` (Task 3, Step 1):

```typescript
  const dragStartPositionRef = useRef<{ id: string; position: { x: number; y: number } } | null>(null)

  const onNodeDragStart = useCallback((_event: React.MouseEvent, node: FlowNode) => {
    dragStartPositionRef.current = { id: node.id, position: { ...node.position } }
  }, [])

  const onNodeDragStop = useCallback((_event: React.MouseEvent, node: FlowNode) => {
    const start = dragStartPositionRef.current
    dragStartPositionRef.current = null
    if (!start || start.id !== node.id) return
    if (start.position.x === node.position.x && start.position.y === node.position.y) return
    history.runCommand(
      createUpdateNodeCommand(node.id, { position: start.position }, { position: node.position }, setNodes),
      { skipExecute: true },
    )
  }, [setNodes, history])
```

(`skipExecute: true` porque o React Flow já aplicou a nova posição ao state durante o próprio drag, via `onNodesChange` — o comando só precisa ser empilhado para o undo funcionar, sem reaplicar a posição.)

Adicione ao import de `./history/commands` (que hoje importa `createAddNodeCommand, createAddEdgeCommand, createRemoveNodesAndEdgesCommand`):

```typescript
import { createAddNodeCommand, createAddEdgeCommand, createRemoveNodesAndEdgesCommand, createUpdateNodeCommand } from './history/commands'
```

- [ ] **Step 2: Wire `onNodeDragStart`/`onNodeDragStop` no `<ReactFlow>`**

No JSX do `<ReactFlow>`, logo após a prop `onMoveEnd={onMoveEnd}`, adicione:

```typescript
            onNodeDragStart={onNodeDragStart}
            onNodeDragStop={onNodeDragStop}
```

- [ ] **Step 3: Debounce da edição de configuração (`onNodeDataChange`) para virar 1 comando de undo por "sessão de edição"**

`onNodeDataChange` hoje é:

```typescript
  const onNodeDataChange = useCallback(
    (nodeId: string, newData: Partial<FlowNode['data']>) => {
      setNodes(nds =>
        nds.map(n => (n.id === nodeId ? { ...n, data: { ...n.data, ...newData } } : n)),
      )
    },
    [setNodes],
  )
```

Troque para:

```typescript
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes

  const dataEditBeforeRef = useRef<Map<string, FlowNode['data']>>(new Map())
  const dataEditTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const onNodeDataChange = useCallback(
    (nodeId: string, newData: Partial<FlowNode['data']>) => {
      if (!dataEditBeforeRef.current.has(nodeId)) {
        const current = nodesRef.current.find(n => n.id === nodeId)
        if (current) dataEditBeforeRef.current.set(nodeId, current.data)
      }

      setNodes(nds =>
        nds.map(n => (n.id === nodeId ? { ...n, data: { ...n.data, ...newData } } : n)),
      )

      if (dataEditTimerRef.current) clearTimeout(dataEditTimerRef.current)
      dataEditTimerRef.current = setTimeout(() => {
        const beforeData = dataEditBeforeRef.current.get(nodeId)
        dataEditBeforeRef.current.delete(nodeId)
        const current = nodesRef.current.find(n => n.id === nodeId)
        if (!beforeData || !current) return
        history.runCommand(
          createUpdateNodeCommand(nodeId, { data: beforeData }, { data: current.data }, setNodes),
          { skipExecute: true },
        )
      }, 800)
    },
    [setNodes, history],
  )
```

- [ ] **Step 4: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 5: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo, arraste um nó para uma nova posição, aperte Ctrl+Z.
Expected: o nó volta para a posição original. Selecione um nó de ação, mude o texto de um campo (ex.: mensagem do WhatsApp), espere ~1s, aperte Ctrl+Z — o campo volta ao valor anterior (edições rápidas em sequência dentro de ~800ms viram um único passo de undo, não um por tecla digitada).

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): undo/redo para mover no e editar configuracao (debounced)"
```

---

## Task 5: Copy/paste/duplicar (Ctrl+C/V/X/D) + seleção múltipla via Shift+clique

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

**Interfaces:**
- Consumes: `createAddNodeCommand`, `createAddEdgeCommand`, `createRemoveNodesAndEdgesCommand` de `./history/commands` (Task 2, já importados).
- Produces: nenhuma interface nova.

- [ ] **Step 1: Habilitar Shift+clique para seleção múltipla**

No JSX do `<ReactFlow>`, adicione a prop `multiSelectionKeyCode` (o padrão da biblioteca é `'Meta'`; o spec pede Shift+clique explicitamente) logo após `nodeTypes={NODE_TYPES}`:

```typescript
            nodeTypes={NODE_TYPES}
            multiSelectionKeyCode="Shift"
```

(A seleção por arrasto no canvas vazio — "selection box" — já funciona com o padrão da biblioteca ao segurar Shift e arrastar; não precisa de configuração adicional.)

- [ ] **Step 2: Ref de clipboard interno + geração de IDs novos com offset**

Adicione, logo após a definição de `dataEditTimerRef` (Task 4):

```typescript
  const clipboardRef = useRef<{ nodes: FlowNode[]; edges: FlowEdge[] } | null>(null)

  const handleCopy = useCallback(() => {
    const selectedNodes = nodes.filter(n => n.selected)
    if (selectedNodes.length === 0) return
    const selectedIds = new Set(selectedNodes.map(n => n.id))
    const internalEdges = edges.filter(e => selectedIds.has(e.source) && selectedIds.has(e.target))
    clipboardRef.current = { nodes: selectedNodes, edges: internalEdges }
  }, [nodes, edges])

  const handlePaste = useCallback(() => {
    const clipboard = clipboardRef.current
    if (!clipboard || clipboard.nodes.length === 0) return

    const idMap = new Map<string, string>()
    const PASTE_OFFSET = 40

    const newNodes: FlowNode[] = clipboard.nodes.map(n => {
      const newId = `${String(n.type)}_${crypto.randomUUID()}`
      idMap.set(n.id, newId)
      return {
        ...n,
        id: newId,
        position: { x: n.position.x + PASTE_OFFSET, y: n.position.y + PASTE_OFFSET },
        selected: true,
        data: { ...n.data },
      } as FlowNode
    })

    const newEdges: FlowEdge[] = clipboard.edges.map(e => ({
      ...e,
      id: `edge_${crypto.randomUUID()}`,
      source: idMap.get(e.source) ?? e.source,
      target: idMap.get(e.target) ?? e.target,
      selected: false,
    } as FlowEdge))

    setNodes(nds => nds.map(n => (n.selected ? { ...n, selected: false } : n)))
    history.runBulkCommand([
      ...newNodes.map(n => createAddNodeCommand(n, setNodes)),
      ...newEdges.map(e => createAddEdgeCommand(e, setEdges)),
    ])
  }, [setNodes, setEdges, history])

  const handleDuplicate = useCallback(() => {
    handleCopy()
    handlePaste()
  }, [handleCopy, handlePaste])
```

(`handleCopy` não precisa passar por `history` — copiar não muda o grafo, só preenche o clipboard interno. `handlePaste`/`handleDuplicate` colam sempre com um offset de 40px da posição original, e a seleção passa a ser só os nós recém-colados — comportamento igual ao de editores de canvas em geral.)

- [ ] **Step 3: Recortar (Ctrl+X) = copiar + deletar a seleção**

Adicione logo após `handleDuplicate`:

```typescript
  const handleCut = useCallback(() => {
    handleCopy()
    handleDeleteSelected()
  }, [handleCopy, handleDeleteSelected])
```

- [ ] **Step 4: Atalhos de teclado Ctrl+C/V/X/D**

O `onKeyDown` do `<ReactFlow>` (Task 3, Step 6) termina hoje com:

```typescript
              if (e.key.toLowerCase() === 'z') {
                e.preventDefault()
                if (e.shiftKey) history.redo()
                else history.undo()
              } else if (e.key.toLowerCase() === 'y') {
                e.preventDefault()
                history.redo()
              }
            }}
```

Troque para (adiciona os ramos de copy/paste/cut/duplicate ao mesmo bloco `if (isTypingTarget || !mod) return`):

```typescript
              if (e.key.toLowerCase() === 'z') {
                e.preventDefault()
                if (e.shiftKey) history.redo()
                else history.undo()
              } else if (e.key.toLowerCase() === 'y') {
                e.preventDefault()
                history.redo()
              } else if (e.key.toLowerCase() === 'c') {
                e.preventDefault()
                handleCopy()
              } else if (e.key.toLowerCase() === 'v') {
                e.preventDefault()
                handlePaste()
              } else if (e.key.toLowerCase() === 'x') {
                e.preventDefault()
                handleCut()
              } else if (e.key.toLowerCase() === 'd') {
                e.preventDefault()
                handleDuplicate()
              }
            }}
```

- [ ] **Step 5: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 6: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo, selecione um nó de ação e um nó IF conectados entre si (clique num, Shift+clique no outro), aperte Ctrl+C depois Ctrl+V.
Expected: dois novos nós aparecem deslocados 40px, já conectados entre si (a mesma conexão interna da seleção original), e selecionados; Ctrl+Z desfaz a colagem inteira num passo só. Ctrl+D sobre uma seleção duplica direto (sem precisar de Ctrl+V separado). Ctrl+X remove a seleção original após copiá-la (Ctrl+V depois cola de volta).

- [ ] **Step 7: Commit**

```bash
git add src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): copy/paste/duplicar nos com selecao multipla via shift+clique"
```

---

## Verificação final da Fase 2b

- [ ] **Step 1: Suíte completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em tudo — nenhuma regressão nas 5 tasks.

- [ ] **Step 2: Fumaça manual completa**

Run: `npm run dev`. Percorra: adicionar nó → Ctrl+Z remove → Ctrl+Shift+Z traz de volta → conectar dois nós → Ctrl+Z desconecta → mover um nó → Ctrl+Z volta a posição → editar um campo de config → esperar 1s → Ctrl+Z reverte → selecionar 2 nós conectados (Shift+clique) → Ctrl+C, Ctrl+V → cola duplicado deslocado e conectado → Ctrl+Z desfaz a colagem inteira → Ctrl+D duplica direto → Ctrl+X recorta e Ctrl+V cola de volta → deletar seleção (Delete) → Ctrl+Z restaura nós e conexões internas.

Após essa verificação, a Fase 2b está completa. Próxima sub-fase do spec (Fase 2c): inserir nó no meio de uma conexão + atalhos adicionais (Ctrl+A, fit view, nudge por seta).
