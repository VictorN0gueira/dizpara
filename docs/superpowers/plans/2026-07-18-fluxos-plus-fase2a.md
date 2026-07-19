# Fluxos Plus — Fase 2a: Validação declarativa de nós Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar visibilidade imediata de configuração incompleta em cada nó do editor — badge visual no canvas, lista de pendências no painel de configuração, e bloqueio de ativar um fluxo automático inválido — sem precisar abrir o modal de execução manual para descobrir o que falta.

**Architecture:** Extrai a validação por-nó hoje embutida dentro de `validateFlow.ts` para um novo módulo `nodeValidation.ts`, expandindo-a para cobrir os nós de ação (`action`, por `resource`+`operation` — hoje sem nenhuma checagem) que faltavam. `validateFlow.ts` passa a reutilizar essa função por nó, mantendo o comportamento e os testes atuais idênticos (mudança é de organização + cobertura, não de contrato). Um novo `FlowValidationContext` (mesmo padrão de `FlowRunContext`) calcula o mapa `nodeId → issues[]` uma vez em `FlowEditor.tsx` e o disponibiliza para os nós via `useFlowValidation()`; um novo componente `NodeIssuesBadge` (mesmo padrão de `NodeRunOverlay`) mostra um badge de alerta no canto superior direito do nó quando há pendências (o canto inferior direito já é ocupado pelo badge de status de execução desde a Fase 1a).

**Tech Stack:** React 18 + TypeScript, `@xyflow/react` v12.11, Tailwind CSS, Vitest.

## Global Constraints

- Não adicionar nenhum tipo de nó novo.
- Framework de teste: Vitest (`npm run test` = `vitest run`). Não há eslint configurado (`npm run lint` não roda).
- **`npm run build` (roda `tsc -b && vite build`) é a verificação de tipos autoritativa** — `npx tsc --noEmit` sozinho já demonstrou nesta feature não pegar tudo que `tsc -b` pega. Rode sempre os três: `npx tsc --noEmit && npm run test && npm run build`.
- Os 12 testes existentes em `src/components/features/flow-editor/__tests__/validateFlow.test.ts` devem continuar passando sem alteração — a refatoração é de organização interna, o contrato público de `validateFlow(nodes, edges): ValidationIssue[]` não muda.
- O badge de status de execução (`NodeRunOverlay`, canto inferior direito) já existe em 6 arquivos: `TriggerNode.tsx`, `ActionNode.tsx`, `IfNode.tsx`, `SwitchNode.tsx`, `DelayNode.tsx` e `AiAgentNode.tsx`. O novo badge de validação vai nesses MESMOS 6 arquivos, canto superior direito — os 3 sub-nós menores (`LlmModelNode`, `HttpToolNode`, `SimpleMemoryNode`) não mostram nenhum badge hoje e ficam fora do escopo desta fase.

---

## Task 1: `nodeValidation.ts` — extrair e expandir a validação por nó (cobrindo ações)

**Files:**
- Create: `src/components/features/flow-editor/nodeValidation.ts`
- Test: `src/components/features/flow-editor/__tests__/nodeValidation.test.ts`
- Modify: `src/components/features/flow-editor/validateFlow.ts` (83 linhas, reescrito para reusar `nodeValidation.ts`)

**Interfaces:**
- Consumes: `FlowNode`, `FlowEdge`, `ActionResource` de `./types`.
- Produces: `getNodeFieldIssues(node: FlowNode): string[]` (pendências de campos obrigatórios do próprio nó, sem olhar o grafo) e `getNodeIssues(node: FlowNode, edges: FlowEdge[]): string[]` (campos + conectividade — trigger sem saída, ou nó não-trigger órfão). Ambos serão importados por: `validateFlow.ts` (Task 1, mesma task), `FlowValidationContext`/`FlowEditor.tsx` (Task 2) e `FlowConfigPanel.tsx` (Task 4).

- [ ] **Step 1: Escrever os testes de `getNodeFieldIssues` para os nós de ação (o que falta hoje)**

Crie `src/components/features/flow-editor/__tests__/nodeValidation.test.ts`:

```typescript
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

  it('ai_agent sem prompt retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('ai1', 'ai_agent', { payload: { system_prompt: '' } })).some(i => i.includes('Prompt'))).toBe(true)
  })

  it('llm_model sem credencial retorna erro', () => {
    expect(getNodeFieldIssues(makeNode('lm1', 'llm_model', { payload: { credential_id: '' } })).some(i => i.includes('Credencial'))).toBe(true)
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
    const node = makeNode('a1', 'action', { resource: 'lead', operation: 'add_note', payload: {} })
    expect(getNodeIssues(node, [edge('t1', 'a1')])).toHaveLength(0)
  })
})
```

- [ ] **Step 2: Rodar os testes para confirmar que falham (arquivo `nodeValidation.ts` não existe)**

Run: `npx vitest run src/components/features/flow-editor/__tests__/nodeValidation.test.ts`
Expected: FAIL — `Cannot find module '../nodeValidation'`.

- [ ] **Step 3: Criar `nodeValidation.ts`**

Crie `src/components/features/flow-editor/nodeValidation.ts`:

```typescript
import type { FlowNode, FlowEdge, ActionResource } from './types'

// ============================================================
// Validação de campos obrigatórios por tipo de node / resource / operation
// (não depende do grafo — só do próprio node)
// ============================================================

export function getNodeFieldIssues(node: FlowNode): string[] {
  const issues: string[] = []
  const data = node.data as Record<string, unknown>
  const payload = (data?.payload ?? {}) as Record<string, unknown>

  if (node.type === 'action') {
    const resource = data?.resource as ActionResource | undefined
    const operation = String(data?.operation ?? '')

    if (resource === 'whatsapp' && operation === 'send_message') {
      if (!String(payload.message ?? '').trim()) issues.push('Mensagem não configurada')
      if (!String(payload.instance_id ?? '').trim()) issues.push('Instância do WhatsApp não selecionada')
    }

    if (resource === 'email' && operation === 'send_email') {
      if (!String(payload.email_config_id ?? '').trim()) issues.push('Configuração de email não selecionada')
      if (!String(payload.subject ?? '').trim()) issues.push('Assunto do email não configurado')
    }

    if (resource === 'lead') {
      if (operation === 'update_field' && !String(payload.field ?? '').trim()) {
        issues.push('Campo do lead não selecionado')
      }
      if (operation === 'change_status' && !String(payload.status ?? '').trim()) {
        issues.push('Status não selecionado')
      }
      if ((operation === 'add_tag' || operation === 'remove_tag') && !String(payload.tag ?? '').trim()) {
        issues.push('Tag não configurada')
      }
      if ((operation === 'assign_to_group' || operation === 'remove_from_group') && !String(payload.group_id ?? '').trim()) {
        issues.push('Grupo não selecionado')
      }
    }

    if (resource === 'tag' && (operation === 'create' || operation === 'delete') && !String(payload.tag ?? '').trim()) {
      issues.push('Nome da tag não configurado')
    }

    if (resource === 'group' && operation === 'create' && !String(payload.name ?? '').trim()) {
      issues.push('Nome do grupo não configurado')
    }

    if (resource === 'campaign' && operation === 'start_for_lead' && !String(payload.campaign_id ?? '').trim()) {
      issues.push('Campanha não selecionada')
    }
  }

  if (node.type === 'http_tool') {
    if (!String(payload.url ?? '').trim()) issues.push('URL não configurada')
  }

  if (node.type === 'logic_if') {
    const field = String(data?.field ?? '').trim()
    const operator = String(data?.operator ?? '').trim()
    if (!field || !operator) issues.push('Campo ou operador da condição não definidos')
  }

  if (node.type === 'logic_switch') {
    const cases = data?.cases as unknown[]
    if (!cases || cases.length === 0) issues.push('Nenhum caso configurado')
  }

  if (node.type === 'ai_agent') {
    if (!String(payload.system_prompt ?? '').trim()) issues.push('Prompt de sistema vazio')
  }

  if (node.type === 'llm_model') {
    if (!String(payload.credential_id ?? '').trim()) issues.push('Credencial não selecionada')
  }

  return issues
}

// ============================================================
// Validação completa de um node: campos + conectividade
// ============================================================

export function getNodeIssues(node: FlowNode, edges: FlowEdge[]): string[] {
  const issues = getNodeFieldIssues(node)
  const isTrigger = typeof node.type === 'string' && node.type.startsWith('trigger_')

  if (isTrigger) {
    const hasOutgoing = edges.some(e => e.source === node.id)
    if (!hasOutgoing) issues.push('Gatilho não está conectado a nenhum nó')
  } else {
    const connected = edges.some(e => e.source === node.id || e.target === node.id)
    if (!connected) issues.push('Nó sem conexões (órfão)')
  }

  return issues
}
```

- [ ] **Step 4: Rodar os testes novos — devem passar**

Run: `npx vitest run src/components/features/flow-editor/__tests__/nodeValidation.test.ts`
Expected: PASS em todos.

- [ ] **Step 5: Reescrever `validateFlow.ts` para reusar `getNodeIssues`**

Substitua o conteúdo de `src/components/features/flow-editor/validateFlow.ts` por:

```typescript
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
    for (const message of getNodeIssues(node, edges)) {
      issues.push({ nodeId: node.id, nodeLabel: label, message })
    }
  }

  return issues
}
```

- [ ] **Step 6: Rodar a suíte completa — os 12 testes existentes de `validateFlow.test.ts` + os novos de `nodeValidation.test.ts` devem passar**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em tudo. `npm run test` deve mostrar 6 arquivos de teste passando (os 5 já existentes + o novo `nodeValidation.test.ts`), nenhum teste quebrado.

- [ ] **Step 7: Commit**

```bash
git add src/components/features/flow-editor/nodeValidation.ts src/components/features/flow-editor/__tests__/nodeValidation.test.ts src/components/features/flow-editor/validateFlow.ts
git commit -m "feat(fluxos-plus): extrair getNodeIssues e cobrir validacao de nos de acao"
```

---

## Task 2: `FlowValidationContext` — mapa de pendências por nó, calculado uma vez em `FlowEditor.tsx`

**Files:**
- Create: `src/components/features/flow-editor/FlowValidationContext.ts`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

**Interfaces:**
- Consumes: `getNodeIssues` de `./nodeValidation` (Task 1).
- Produces: `useFlowValidation(): { nodeIssues: Record<string, string[]> }` — hook consumido pela Task 3 (`NodeIssuesBadge`) e pela Task 4 (`FlowConfigPanel`).

- [ ] **Step 1: Criar `FlowValidationContext.ts`**

Crie `src/components/features/flow-editor/FlowValidationContext.ts` (mesmo padrão de `FlowRunContext.ts`):

```typescript
import { createContext, useContext } from 'react'

type FlowValidationContextValue = {
  nodeIssues: Record<string, string[]>
}

const FlowValidationContext = createContext<FlowValidationContextValue>({ nodeIssues: {} })

export const FlowValidationProvider = FlowValidationContext.Provider
export const useFlowValidation = () => useContext(FlowValidationContext)
```

- [ ] **Step 2: Calcular o mapa em `FlowEditor.tsx` e envolver a árvore com o novo Provider**

Em `src/components/features/flow-editor/FlowEditor.tsx`, adicione ao bloco de imports (após a linha que importa `NODE_ACCENT` de `./theme`):

```typescript
import { getNodeIssues } from './nodeValidation'
import { FlowValidationProvider } from './FlowValidationContext'
```

Adicione um `useMemo` que calcula o mapa, logo após a definição de `flowRunCtx` (`const flowRunCtx = useMemo(() => ({ nodeStatuses }), [nodeStatuses])`):

```typescript
  const flowValidationCtx = useMemo(() => {
    const nodeIssues: Record<string, string[]> = {}
    for (const node of nodes) {
      nodeIssues[node.id] = getNodeIssues(node, edges)
    }
    return { nodeIssues }
  }, [nodes, edges])
```

No JSX de retorno do componente, o topo hoje é:

```typescript
  return (
    <FlowEditorContext.Provider value={flowEditorCtx}>
    <FlowRunProvider value={flowRunCtx}>
    <div className="flex flex-col h-full">
```

e o fechamento no final é:

```typescript
    </div>
    </FlowRunProvider>
    </FlowEditorContext.Provider>
  )
}
```

Troque para adicionar o novo Provider por fora do `FlowRunProvider`:

```typescript
  return (
    <FlowEditorContext.Provider value={flowEditorCtx}>
    <FlowValidationProvider value={flowValidationCtx}>
    <FlowRunProvider value={flowRunCtx}>
    <div className="flex flex-col h-full">
```

```typescript
    </div>
    </FlowRunProvider>
    </FlowValidationProvider>
    </FlowEditorContext.Provider>
  )
}
```

- [ ] **Step 3: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/FlowValidationContext.ts src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): FlowValidationContext calcula pendencias por no"
```

---

## Task 3: `NodeIssuesBadge` — badge visual no canto superior direito dos nós

**Files:**
- Create: `src/components/features/flow-editor/nodes/NodeIssuesBadge.tsx`
- Modify: `src/components/features/flow-editor/nodes/TriggerNode.tsx`, `ActionNode.tsx`, `IfNode.tsx`, `SwitchNode.tsx`, `DelayNode.tsx`, `AiAgentNode.tsx` (adicionar 1 linha em cada, ao lado de `<NodeRunOverlay nodeId={id} />`)

**Interfaces:**
- Consumes: `useFlowValidation` de `../FlowValidationContext` (Task 2).
- Produces: componente `NodeIssuesBadge({ nodeId }: { nodeId: string })`, consumido pelos 6 arquivos de nó.

- [ ] **Step 1: Criar `NodeIssuesBadge.tsx`**

Crie `src/components/features/flow-editor/nodes/NodeIssuesBadge.tsx`:

```typescript
import { Warning } from '@phosphor-icons/react'
import { useFlowValidation } from '../FlowValidationContext'

export function NodeIssuesBadge({ nodeId }: { nodeId: string }) {
  const { nodeIssues } = useFlowValidation()
  const issues = nodeIssues[nodeId]
  if (!issues || issues.length === 0) return null

  return (
    <div
      className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-amber-400 border-2 border-white dark:border-slate-900 shadow-sm flex items-center justify-center z-10"
      title={issues.join('; ')}
    >
      <Warning size={11} weight="fill" className="text-white" />
    </div>
  )
}
```

- [ ] **Step 2: Adicionar o badge nos 6 arquivos de nó, ao lado de `NodeRunOverlay`**

Em cada um dos 6 arquivos abaixo, adicione o import e a linha do componente logo após o `<NodeRunOverlay nodeId={id} />` já existente.

`src/components/features/flow-editor/nodes/TriggerNode.tsx` — o import hoje é:

```typescript
import { NodeRunOverlay } from './NodeRunOverlay'
```

Troque para:

```typescript
import { NodeRunOverlay } from './NodeRunOverlay'
import { NodeIssuesBadge } from './NodeIssuesBadge'
```

E o JSX hoje é:

```typescript
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} shape="trigger">
      <NodeRunOverlay nodeId={id} />
```

Troque para:

```typescript
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} shape="trigger">
      <NodeRunOverlay nodeId={id} />
      <NodeIssuesBadge nodeId={id} />
```

Repita exatamente o mesmo padrão (import + linha logo após `<NodeRunOverlay nodeId={id} />`) em:
- `src/components/features/flow-editor/nodes/ActionNode.tsx`
- `src/components/features/flow-editor/nodes/IfNode.tsx`
- `src/components/features/flow-editor/nodes/SwitchNode.tsx`
- `src/components/features/flow-editor/nodes/DelayNode.tsx`
- `src/components/features/flow-editor/nodes/AiAgentNode.tsx`

(Todos os 6 arquivos já têm exatamente a linha `import { NodeRunOverlay } from './NodeRunOverlay'` e exatamente a linha `<NodeRunOverlay nodeId={id} />` dentro do JSX — o padrão de edição é idêntico nos 6.)

- [ ] **Step 3: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 4: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo, adicione um nó de ação "WhatsApp" sem preencher a mensagem.
Expected: o nó mostra um badge âmbar com ícone de alerta no canto superior direito; passar o mouse sobre ele mostra a lista de pendências no `title` (tooltip nativo do navegador).

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/nodes/NodeIssuesBadge.tsx src/components/features/flow-editor/nodes/TriggerNode.tsx src/components/features/flow-editor/nodes/ActionNode.tsx src/components/features/flow-editor/nodes/IfNode.tsx src/components/features/flow-editor/nodes/SwitchNode.tsx src/components/features/flow-editor/nodes/DelayNode.tsx src/components/features/flow-editor/nodes/AiAgentNode.tsx
git commit -m "feat(fluxos-plus): badge de pendencias de configuracao no canto superior do no"
```

---

## Task 4: Lista de pendências no painel de configuração

**Files:**
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx`

**Interfaces:**
- Consumes: `getNodeIssues` de `./nodeValidation` (Task 1). Não usa o Context da Task 2 porque `FlowConfigPanel` já recebe `edges` diretamente via props (não precisa do mapa pré-calculado).
- Produces: nenhuma interface nova.

- [ ] **Step 1: Importar `getNodeIssues` e calcular as pendências do node selecionado**

Em `src/components/features/flow-editor/FlowConfigPanel.tsx`, o bloco de imports do topo hoje termina com (linha 27):

```typescript
} from './types'
```

Adicione logo após:

```typescript
import { getNodeIssues } from './nodeValidation'
```

A assinatura da função exportada (linha 214) é:

```typescript
export function FlowConfigPanel({ selectedNode, onChangeData, nodes = [], edges = [], flowId, orgId: orgIdProp }: Props) {
  const { org } = useOrg()
  const orgId = orgIdProp ?? org?.id

  const contextVars = selectedNode ? buildContextVars(selectedNode.id, nodes, edges) : LEAD_VARS
```

Adicione a linha do cálculo de pendências logo após `contextVars`:

```typescript
export function FlowConfigPanel({ selectedNode, onChangeData, nodes = [], edges = [], flowId, orgId: orgIdProp }: Props) {
  const { org } = useOrg()
  const orgId = orgIdProp ?? org?.id

  const contextVars = selectedNode ? buildContextVars(selectedNode.id, nodes, edges) : LEAD_VARS
  const nodeIssues = selectedNode ? getNodeIssues(selectedNode, edges) : []
```

- [ ] **Step 2: Renderizar a lista de pendências como primeiro elemento do corpo do painel**

Mais adiante no mesmo arquivo (linha 351-362), o painel (só renderizado quando `selectedNode` existe — o `if (!selectedNode) return (...)` de early-return já passou nessa altura) monta:

```typescript
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200">
        <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mb-0.5">
          Configurar node
        </p>
        <p className={`text-sm font-semibold ${nodeColor}`}>{nodeLabel}</p>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {/* ---- TRIGGER nodes ---- */}
```

Troque para (adiciona o bloco de pendências como primeiro filho do "Body", antes do bloco de TRIGGER nodes):

```typescript
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200">
        <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mb-0.5">
          Configurar node
        </p>
        <p className={`text-sm font-semibold ${nodeColor}`}>{nodeLabel}</p>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {/* ---- Pendências de configuração ---- */}
        {nodeIssues.length > 0 && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-700/50 bg-amber-50 dark:bg-amber-900/20 px-3 py-2">
            <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 mb-1">
              {nodeIssues.length === 1 ? '1 pendência' : `${nodeIssues.length} pendências`}
            </p>
            <ul className="space-y-0.5">
              {nodeIssues.map((issue, i) => (
                <li key={i} className="text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1">
                  <span className="mt-0.5">•</span>
                  <span>{issue}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* ---- TRIGGER nodes ---- */}
```

(O bloco não leva `mx-4`/`mt-3` próprio porque o pai `<div className="... p-4 flex flex-col gap-4">` já dá padding e espaçamento entre filhos — mantém consistência com os demais blocos condicionais do body, que também não têm margem própria.)

- [ ] **Step 3: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 4: Verificação visual manual**

Run: `npm run dev`. Selecione um nó IF sem campo/operador definidos.
Expected: o painel de configuração mostra, acima dos campos de IF, uma caixa âmbar listando "Campo ou operador da condição não definidos".

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(fluxos-plus): lista de pendencias de configuracao no painel do no selecionado"
```

---

## Task 5: Bloquear o botão "Ativar" quando o fluxo tem pendências

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditorToolbar.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

**Interfaces:**
- Consumes: `validateFlow` de `./validateFlow` (já existe, agora reusa `getNodeIssues` da Task 1).
- Produces: `FlowEditorToolbar`'s `Props` ganha um campo novo `validationIssueCount: number` (obrigatório). A prop `onToggleEnable` continua com a mesma assinatura.

- [ ] **Step 1: Adicionar `validationIssueCount` à `Props` e bloquear `handleToggle` em `FlowEditorToolbar.tsx`**

Em `src/components/features/flow-editor/FlowEditorToolbar.tsx`, a `type Props` hoje é:

```typescript
type Props = {
  flowName: string
  enabled: boolean
  isSaving: boolean
  onBack: () => void
  onSave: () => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onRun?: () => void
}
```

Troque para:

```typescript
type Props = {
  flowName: string
  enabled: boolean
  isSaving: boolean
  validationIssueCount: number
  onBack: () => void
  onSave: () => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onRun?: () => void
}
```

A assinatura da função exportada hoje é:

```typescript
export function FlowEditorToolbar({ flowName, enabled, isSaving, onBack, onSave, onToggleEnable, onRun }: Props) {
```

Troque para:

```typescript
export function FlowEditorToolbar({ flowName, enabled, isSaving, validationIssueCount, onBack, onSave, onToggleEnable, onRun }: Props) {
```

A função `handleToggle` hoje é:

```typescript
  async function handleToggle() {
    if (isToggling) return
    setIsToggling(true)
    try {
      await onToggleEnable(!enabled)
    } finally {
      setIsToggling(false)
    }
  }
```

Troque para (bloqueia só quando está tentando ATIVAR — desativar um fluxo já ativo nunca é bloqueado):

```typescript
  async function handleToggle() {
    if (isToggling) return
    if (!enabled && validationIssueCount > 0) {
      toast.error(
        validationIssueCount === 1
          ? 'O fluxo tem 1 pendência de configuração — corrija antes de ativar.'
          : `O fluxo tem ${validationIssueCount} pendências de configuração — corrija antes de ativar.`,
      )
      return
    }
    setIsToggling(true)
    try {
      await onToggleEnable(!enabled)
    } finally {
      setIsToggling(false)
    }
  }
```

Isso requer importar `toast` de `sonner` — adicione ao topo do arquivo, junto aos imports existentes (linha 1-2 hoje são `import { useState } from 'react'` e `import { ArrowLeft, FloppyDisk, Play, Power } from '@phosphor-icons/react'`):

```typescript
import { toast } from 'sonner'
```

- [ ] **Step 2: Desabilitar visualmente o botão e explicar o motivo via `title`**

O botão "Ativar/Desativar" hoje é:

```typescript
      <button
        onClick={handleToggle}
        disabled={isToggling}
        className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-all disabled:opacity-50
          ${enabled
            ? 'border-red-200 text-red-600 hover:bg-red-50'
            : 'border-green-200 text-green-600 hover:bg-green-50'
          }`}
      >
        <Power size={14} />
        {isToggling ? '…' : enabled ? 'Desativar' : 'Ativar'}
      </button>
```

Troque para:

```typescript
      <button
        onClick={handleToggle}
        disabled={isToggling}
        title={!enabled && validationIssueCount > 0 ? 'Corrija as pendências de configuração antes de ativar' : undefined}
        className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-all disabled:opacity-50
          ${enabled
            ? 'border-red-200 text-red-600 hover:bg-red-50'
            : !enabled && validationIssueCount > 0
              ? 'border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed hover:bg-transparent'
              : 'border-green-200 text-green-600 hover:bg-green-50'
          }`}
      >
        <Power size={14} />
        {isToggling ? '…' : enabled ? 'Desativar' : 'Ativar'}
      </button>
```

(O clique ainda é permitido — `handleToggle` mostra o toast explicando o motivo em vez de simplesmente não fazer nada; o estilo acinzentado comunica visualmente que não vai funcionar antes mesmo do clique.)

- [ ] **Step 3: Passar `validationIssueCount` de `FlowEditor.tsx` para o Toolbar**

Em `src/components/features/flow-editor/FlowEditor.tsx`, adicione ao bloco de imports:

```typescript
import { validateFlow } from './validateFlow'
```

Adicione um `useMemo` logo após `flowValidationCtx` (Task 2):

```typescript
  const validationIssueCount = useMemo(
    () => validateFlow(nodes, edges).length,
    [nodes, edges],
  )
```

O JSX que monta `FlowEditorToolbar` hoje é:

```typescript
      <FlowEditorToolbar
        flowName={flow.name}
        enabled={flow.enabled}
        isSaving={isSaving}
        onBack={onBack}
        onSave={handleSave}
        onToggleEnable={onToggleEnable}
        onRun={() => setShowRunModal(true)}
      />
```

Troque para:

```typescript
      <FlowEditorToolbar
        flowName={flow.name}
        enabled={flow.enabled}
        isSaving={isSaving}
        validationIssueCount={validationIssueCount}
        onBack={onBack}
        onSave={handleSave}
        onToggleEnable={onToggleEnable}
        onRun={() => setShowRunModal(true)}
      />
```

- [ ] **Step 4: Verificação completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em todos os três.

- [ ] **Step 5: Verificação visual manual**

Run: `npm run dev`. Abra um fluxo inválido (ex.: sem gatilho conectado) e tente clicar em "Ativar".
Expected: toast de erro explicando quantas pendências existem, botão com aparência acinzentada/desabilitada e tooltip explicando o motivo ao passar o mouse; um fluxo válido continua ativando normalmente; desativar um fluxo já ativo nunca é bloqueado, mesmo que ele tenha pendências.

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/FlowEditorToolbar.tsx src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): bloquear ativacao de fluxo com pendencias de configuracao"
```

---

## Verificação final da Fase 2a

- [ ] **Step 1: Suíte completa**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: PASS em tudo — nenhuma regressão nas 5 tasks, todos os testes de `validateFlow.test.ts` e `nodeValidation.test.ts` verdes.

- [ ] **Step 2: Fumaça manual completa**

Run: `npm run dev`. Percorra: criar um nó de ação WhatsApp sem preencher nada → ver o badge âmbar no canto superior direito do nó → selecionar o nó → ver a lista de pendências no painel → preencher mensagem e instância → badge some, painel some → tentar ativar um fluxo com um nó IF mal configurado → ver o toast de bloqueio e o botão acinzentado → corrigir a condição do IF → botão "Ativar" volta ao normal e funciona.

Após essa verificação, a Fase 2a está completa. Próximas sub-fases do spec (Fase 2): 2b (undo/redo por Command Pattern) e 2c (copy/paste, inserir nó na conexão, atalhos de teclado).
