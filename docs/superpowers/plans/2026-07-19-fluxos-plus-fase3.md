# Fluxos Plus — Fase 3 (Dados encadeados entre nós) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fluxos podem referenciar o output de um nó anterior via `{no:<alias>.<campo>}`, com o mesmo mecanismo de token que hoje resolve `{nome}`, `{email}` etc, e o frontend expõe esses tokens (com valor real de exemplo do último run) para o usuário copiar/inserir.

**Architecture:** Backend: extrai a interpolação de tokens (hoje duplicada em `executeActionNode` e `executeAiAgentNode`) para uma função pura testável `resolveTokens` em `tokens.ts`, que resolve tanto os 8 tokens fixos de lead quanto o formato novo `{no:alias.campo}` (alias → nodeId via `nodes`, nodeId → `output` via `nodesLog` já mantido durante toda a travessia — **não precisa de um mapa novo**, `nodesLog` já vive durante toda a execução). Frontend: cada nó ganha `data.alias` (gerado automaticamente, editável), e o painel "Dados do nó anterior" que **já existe** (`PrevNodeOutputPanel`, hoje limitado a predecessores diretos e emitindo tokens sem namespace) passa a cobrir todos os nós a montante (BFS reverso, já existe como `getUpstreamTypes`) e emitir o token correto `{no:alias.campo}`.

**Tech Stack:** Deno (Edge Function `supabase/functions/flow-processor`), React + TypeScript + Vitest (frontend `src/components/features/flow-editor`).

## Global Constraints

- Zero quebra: os 8 tokens de lead existentes (`{nome}`, `{email}`, `{telefone}`, `{status}`, `{score}`, `{tags}`, `{ai_response}`, `{ai_model}`) continuam funcionando exatamente como hoje, byte a byte.
- Nenhum tipo de nó novo é adicionado.
- Deploy do `flow-processor` no self-hosted é 100% manual via SSH — a última tarefa deste plano é um roteiro guiado, não um script automatizável; cada comando é confirmado com o humano antes de rodar, principalmente qualquer coisa que afete produção.
- `npm run build` (`tsc -b && vite build`) é a checagem de tipo autoritativa do frontend — `npx tsc --noEmit` sozinho já demonstrou nesta sessão que não pega tudo (imports não usados sob `noUnusedLocals`). Rodar `npm run build` antes de considerar qualquer tarefa frontend pronta.
- O backend (`supabase/functions/flow-processor`) roda em Deno, runtime separado do frontend Vite/Vitest — os testes da Tarefa 1 usam `deno test`, não `npm run test`.

---

### Task 1: Backend — extrair resolução de tokens para `tokens.ts` e suportar `{no:alias.campo}`

**Files:**
- Create: `supabase/functions/flow-processor/tokens.ts`
- Create: `supabase/functions/flow-processor/tokens.test.ts`
- Modify: `supabase/functions/flow-processor/index.ts:606-878` (função `executeActionNode` — assinatura + 2 chamadas a `interpolate`)
- Modify: `supabase/functions/flow-processor/index.ts:885-1050` (função `executeAiAgentNode` — 2 chamadas a `interpolate`)
- Modify: `supabase/functions/flow-processor/index.ts:552` (call site de `executeActionNode` dentro de `traverseGraph`)

**Interfaces:**
- Produces: `resolveTokens(text: string, lead: LeadLike, nodes: NodeLike[], nodesLog: NodeLogLike[]): string` — export de `tokens.ts`, usada pelas Tarefas 1 (única tarefa que a chama no backend). Frontend NÃO importa este arquivo (runtimes separados).
- Consumes: nada de tarefas anteriores (é a primeira tarefa do plano).

- [ ] **Step 1: Escrever `tokens.ts` com as funções puras**

Crie `supabase/functions/flow-processor/tokens.ts`:

```ts
// Tipos estruturais mínimos (sem import de index.ts — evita import circular e mantém o arquivo testável isoladamente)
export interface LeadLike {
  name: string
  email?: string | null
  phone?: string | null
  status: string
  lead_score?: number | null
  tags?: string[] | null
  [key: string]: unknown
}

export interface NodeLike {
  id: string
  data: Record<string, unknown>
}

export interface NodeLogLike {
  node_id: string
  output?: unknown
}

function interpolateLeadTokens(text: string, lead: LeadLike): string {
  return text
    .replace(/\{nome\}/g, lead.name)
    .replace(/\{email\}/g, lead.email ?? '')
    .replace(/\{telefone\}/g, lead.phone ?? '')
    .replace(/\{status\}/g, lead.status)
    .replace(/\{score\}/g, String(lead.lead_score ?? 0))
    .replace(/\{tags\}/g, (lead.tags ?? []).join(', '))
    .replace(/\{ai_response\}/g, (lead.ai_response as string) ?? '')
    .replace(/\{ai_model\}/g, (lead.ai_model as string) ?? '')
}

function resolveValueAtPath(value: unknown, pathParts: string[]): unknown {
  let current = value
  for (const part of pathParts) {
    if (current == null) return undefined
    if (typeof current === 'string') {
      try {
        current = JSON.parse(current)
      } catch {
        return undefined
      }
    }
    if (typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const NODE_TOKEN_PATTERN = /\{no:([a-zA-Z0-9_-]+)((?:\.[a-zA-Z0-9_-]+)+)\}/g

// {no:<alias>.<campo>} : alias -> nodeId via `nodes` (node.data.alias), nodeId -> output via `nodesLog`.
// Token sem alias correspondente ou sem log ainda disponível: mantido literal (mesmo comportamento
// do interpolate atual para qualquer token fora da lista fixa). Alias resolvido mas campo ausente: ''.
export function interpolateNodeTokens(text: string, nodes: NodeLike[], nodesLog: NodeLogLike[]): string {
  return text.replace(NODE_TOKEN_PATTERN, (match, alias: string, pathStr: string) => {
    const targetNode = nodes.find(n => String(n.data?.alias ?? '') === alias)
    if (!targetNode) return match
    const log = nodesLog.find(l => l.node_id === targetNode.id)
    if (!log || log.output === undefined) return match
    const pathParts = pathStr.slice(1).split('.')
    const resolved = resolveValueAtPath(log.output, pathParts)
    if (resolved === undefined || resolved === null) return ''
    return typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
  })
}

export function resolveTokens(text: string, lead: LeadLike, nodes: NodeLike[], nodesLog: NodeLogLike[]): string {
  return interpolateNodeTokens(interpolateLeadTokens(text, lead), nodes, nodesLog)
}
```

- [ ] **Step 2: Escrever os testes (RED primeiro — rode antes de ter certeza que passam)**

Crie `supabase/functions/flow-processor/tokens.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { resolveTokens } from './tokens.ts'

const lead = {
  name: 'Maria', email: 'maria@x.com', phone: '11999999999',
  status: 'novo', lead_score: 80, tags: ['vip', 'quente'],
  ai_response: 'Olá, tudo bem?', ai_model: 'gpt-4o',
}

Deno.test('resolveTokens - mantém os 8 tokens de lead funcionando', () => {
  const text = '{nome} <{email}> {telefone} {status} {score} {tags} | {ai_response} / {ai_model}'
  const result = resolveTokens(text, lead, [], [])
  assertEquals(result, 'Maria <maria@x.com> 11999999999 novo 80 vip, quente | Olá, tudo bem? / gpt-4o')
})

Deno.test('resolveTokens - resolve {no:alias.campo} simples via nodesLog', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  const nodesLog = [{ node_id: 'n1', output: { status: 200, body: 'ok' } }]
  assertEquals(resolveTokens('Status: {no:http1.status}', lead, nodes, nodesLog), 'Status: 200')
})

Deno.test('resolveTokens - resolve campo aninhado dentro de body JSON (string)', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  const nodesLog = [{ node_id: 'n1', output: { status: 200, body: '{"cliente":{"nome":"Ana"}}' } }]
  assertEquals(resolveTokens('{no:http1.body.cliente.nome}', lead, nodes, nodesLog), 'Ana')
})

Deno.test('resolveTokens - alias sem node correspondente mantém token literal', () => {
  assertEquals(resolveTokens('{no:inexistente.campo}', lead, [], []), '{no:inexistente.campo}')
})

Deno.test('resolveTokens - alias existe mas nó ainda não rodou (sem log) mantém token literal', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  assertEquals(resolveTokens('{no:http1.status}', lead, nodes, []), '{no:http1.status}')
})

Deno.test('resolveTokens - nó rodou mas campo pedido não existe no output vira string vazia', () => {
  const nodes = [{ id: 'n1', data: { alias: 'http1' } }]
  const nodesLog = [{ node_id: 'n1', output: { status: 200 } }]
  assertEquals(resolveTokens('[{no:http1.body}]', lead, nodes, nodesLog), '[]')
})

Deno.test('resolveTokens - resposta do agente de IA via alias', () => {
  const nodes = [{ id: 'a1', data: { alias: 'agente1' } }]
  const nodesLog = [{ node_id: 'a1', output: { model: 'gpt-4o', tokens_used: 12, ai_response: 'Resposta gerada' } }]
  assertEquals(resolveTokens('{no:agente1.ai_response}', lead, nodes, nodesLog), 'Resposta gerada')
})
```

- [ ] **Step 3: Rodar os testes**

Primeiro confirme que o Deno está disponível: `deno --version`. Se houver um `deno.json`/`import_map.json` em `supabase/functions/` ou na raiz do projeto, use-o (ex: `deno test --config <caminho> ...`); caso contrário:

Run: `deno test --allow-none supabase/functions/flow-processor/tokens.test.ts`
Expected: `ok | 7 passed | 0 failed`

- [ ] **Step 4: Substituir a interpolação duplicada em `executeActionNode`**

Em `supabase/functions/flow-processor/index.ts`, adicione o import no topo do arquivo (junto aos outros imports):

```ts
import { resolveTokens } from './tokens.ts'
```

Altere a assinatura de `executeActionNode` (linha 606-613) para receber `nodes`:

```ts
async function executeActionNode(
  supabase: ReturnType<typeof createClient>,
  node: FlowNode,
  nodes: FlowNode[],
  lead: Lead,
  orgId: string,
  flowId: string,
  nodesLog: NodeLog[],
  nodeStart: number,
) {
```

Remova por completo o bloco da closure `interpolate` (linhas 623-631):

```ts
    const interpolate = (text: string) => text
      .replace(/\{nome\}/g, lead.name)
      .replace(/\{email\}/g, lead.email ?? '')
      .replace(/\{telefone\}/g, lead.phone ?? '')
      .replace(/\{status\}/g, lead.status)
      .replace(/\{score\}/g, String(lead.lead_score ?? 0))
      .replace(/\{tags\}/g, (lead.tags ?? []).join(', '))
      .replace(/\{ai_response\}/g, ((lead as Record<string, unknown>).ai_response as string) ?? '')
      .replace(/\{ai_model\}/g, ((lead as Record<string, unknown>).ai_model as string) ?? '')
```

Substitua cada chamada `interpolate(X)` dentro de `executeActionNode` por `resolveTokens(X, lead, nodes, nodesLog)` — são as linhas que hoje fazem `interpolate(String(payload.message ?? ''))` (mensagem WhatsApp), `interpolate(String(payload.subject ?? ''))` e `interpolate(String(payload.body ?? payload.message ?? ''))` (assunto/corpo do email).

Adicione resolução de tokens também na URL da ação HTTP (linha 710), que hoje não passa por interpolação nenhuma. Troque:

```ts
      const rawUrl = String(payload.url ?? '')
```

por:

```ts
      const rawUrl = resolveTokens(String(payload.url ?? ''), lead, nodes, nodesLog)
```

Atualize o único call site de `executeActionNode`, dentro de `traverseGraph` (linha 552):

```ts
      await executeActionNode(supabase, currentNode, nodes, lead, orgId, flowId, nodesLog, nodeStart)
```

- [ ] **Step 5: Substituir a interpolação duplicada em `executeAiAgentNode`**

Essa função (linhas 885-890) já recebe `nodes` e `edges` — não precisa mudar a assinatura. Remova o bloco duplicado da closure `interpolate` (linhas 899-907, idêntico byte a byte ao de `executeActionNode`) e troque as duas chamadas `interpolate(String(payload.system_prompt ?? ''))` e `interpolate(String(payload.user_message ?? lead.name ?? ''))` por `resolveTokens(..., lead, nodes, nodesLog)`.

- [ ] **Step 6: Rodar os testes de novo e verificar tipos**

Run: `deno test --allow-none supabase/functions/flow-processor/tokens.test.ts`
Expected: `ok | 7 passed | 0 failed`

Run: `deno check supabase/functions/flow-processor/index.ts` (ou `deno task check` se existir no `deno.json`)
Expected: sem erros de tipo.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/flow-processor/tokens.ts supabase/functions/flow-processor/tokens.test.ts supabase/functions/flow-processor/index.ts
git commit -m "feat(flow-processor): extrair resolveTokens e suportar {no:alias.campo}"
```

---

### Task 2: Frontend — alias por nó (geração automática + edição no painel)

**Files:**
- Modify: `src/components/features/flow-editor/nodeDefaults.ts`
- Create: `src/components/features/flow-editor/__tests__/nodeDefaults.test.ts`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (dois pontos: `onDrop` e `handleEdgeInsertSelect`)
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx:353-361` (header do painel)

**Interfaces:**
- Consumes: `getDefaultNodeData(type, resource)` de `nodeDefaults.ts` (já existe, criada na Fase 2c — não muda).
- Produces: `ALIAS_ELIGIBLE_TYPES: Set<FlowNode['type']>` e `generateNodeAlias(type: FlowNode['type'], resource: string | undefined, existingNodes: FlowNode[]): string`, ambos exportados de `nodeDefaults.ts` — consumidos por esta mesma tarefa em `FlowEditor.tsx`/`FlowConfigPanel.tsx`, e pela Tarefa 3 (`FlowConfigPanel.tsx`, para decidir quais nós entram no picker de variáveis).

- [ ] **Step 1: Escrever o teste de `generateNodeAlias` (RED)**

Crie `src/components/features/flow-editor/__tests__/nodeDefaults.test.ts`:

```ts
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
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `npm run test -- nodeDefaults`
Expected: FAIL — `generateNodeAlias`/`ALIAS_ELIGIBLE_TYPES` não existem ainda.

- [ ] **Step 3: Implementar em `nodeDefaults.ts`**

Adicione ao final de `src/components/features/flow-editor/nodeDefaults.ts` (depois de `getDefaultNodeData`, sem alterar a função existente):

```ts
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
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `npm run test -- nodeDefaults`
Expected: 7 testes passando.

- [ ] **Step 5: Atribuir alias ao criar nó via drag&drop (`onDrop`) em `FlowEditor.tsx`**

Em `FlowEditor.tsx`, importe as duas novas exportações junto ao import já existente:

```ts
import { getDefaultNodeData, generateNodeAlias, ALIAS_ELIGIBLE_TYPES } from './nodeDefaults'
```

Dentro de `onDrop`, a variável `resource` (linha `const resource = event.dataTransfer.getData('application/reactflow-resource')`, string vazia `''` quando o tipo arrastado não é `action`) já está em escopo e é exatamente o que `getDefaultNodeData(type as FlowNode['type'], resource)` já recebe — não existe (nem é preciso criar) uma variável `actionResource` separada. Logo depois de montar `newNode`, adicione, antes do `history.runCommand(createAddNodeCommand(newNode, setNodes))`:

```ts
      if (ALIAS_ELIGIBLE_TYPES.has(newNode.type as FlowNode['type'])) {
        newNode.data = { ...newNode.data, alias: generateNodeAlias(newNode.type as FlowNode['type'], resource, nodes) }
      }
```

- [ ] **Step 6: Atribuir alias ao inserir nó na conexão (`handleEdgeInsertSelect`) em `FlowEditor.tsx`**

Na mesma função, logo depois de montar `newNode` (que já chama `getDefaultNodeData(type, resource)`), antes de montar `edgeToNew`:

```ts
    if (ALIAS_ELIGIBLE_TYPES.has(type)) {
      newNode.data = { ...newNode.data, alias: generateNodeAlias(type, resource, nodes) }
    }
```

- [ ] **Step 7: Rodar build+testes do frontend**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde.

- [ ] **Step 8: Campo de alias editável no header do painel (`FlowConfigPanel.tsx`)**

Em `FlowConfigPanel.tsx`, importe `ALIAS_ELIGIBLE_TYPES` de `./nodeDefaults` junto aos outros imports do topo do arquivo.

Substitua o bloco do Header (linhas 355-361):

```tsx
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200">
        <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mb-0.5">
          Configurar node
        </p>
        <p className={`text-sm font-semibold ${nodeColor}`}>{nodeLabel}</p>
      </div>
```

por:

```tsx
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200">
        <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mb-0.5">
          Configurar node
        </p>
        <p className={`text-sm font-semibold ${nodeColor}`}>{nodeLabel}</p>
        {ALIAS_ELIGIBLE_TYPES.has(type as FlowNode['type']) && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="text-[10px] text-slate-400">Apelido (usado em {'{no:apelido.campo}'}):</span>
            <input
              type="text"
              value={String((data as Record<string, unknown>)?.alias ?? '')}
              onChange={(e) => patch({ alias: e.target.value.trim().replace(/[^a-zA-Z0-9_-]/g, '') })}
              className="text-[11px] font-mono px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 w-24 focus:outline-none focus:ring-1 focus:ring-blue-400"
            />
          </div>
        )}
      </div>
```

- [ ] **Step 9: Rodar build+testes de novo**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde.

- [ ] **Step 10: Commit**

```bash
git add src/components/features/flow-editor/nodeDefaults.ts src/components/features/flow-editor/__tests__/nodeDefaults.test.ts src/components/features/flow-editor/FlowEditor.tsx src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(fluxos-plus): apelido por no (alias), gerado automaticamente e editavel"
```

---

### Task 3: Frontend — picker de variáveis com outputs a montante (reaproveitando `PrevNodeOutputPanel`)

**Files:**
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx` (função `getUpstreamTypes` linhas 52-71, `buildContextVars` linhas 73-76, query `prevNodeOutputs` linhas 222-244, componente `PrevNodeOutputPanel` linhas 505-558, e os 3 campos hoje sem `VarChips`: URL da ação HTTP ~linha 1288-1297, assunto do email ~linha 1236-1242, URL do `http_tool`)
- Modify: `src/components/features/flow-editor/HttpToolConfigPanel.tsx:127-139` (URL do http_tool)
- Create: `src/components/features/flow-editor/__tests__/buildContextVars.test.ts`

**Interfaces:**
- Consumes: `ALIAS_ELIGIBLE_TYPES` de `nodeDefaults.ts` (Tarefa 2); `FlowVar` type e `VarChips` component já existentes em `FlowConfigPanel.tsx` (não mudam de assinatura).
- Produces: `getUpstreamNodes(nodeId, nodes, edges): FlowNode[]` (substitui `getUpstreamTypes` — mesma função de BFS reverso, mas retorna os nós, não só os tipos) e `buildContextVars(nodeId, nodes, edges): FlowVar[]` com assinatura preservada (nada fora deste arquivo depende do tipo de retorno mudar).

**Nota de design**: este projeto já tem um painel (`PrevNodeOutputPanel`, dentro de `FlowConfigPanel.tsx`) que mostra o output real do último run e permite copiar como token — é essencialmente o "picker com valor de exemplo" que a Fase 3 pede. Hoje ele tem 2 limitações: (1) só mostra o **predecessor direto**, não todos os nós a montante; (2) o token que ele gera é `{campo}` sem namespace — não bate com o formato `{no:alias.campo}` que o backend (Tarefa 1) resolve. Esta tarefa corrige as duas coisas em vez de criar um componente novo.

- [ ] **Step 1: Escrever o teste de `getUpstreamNodes`/`buildContextVars` (RED)**

Crie `src/components/features/flow-editor/__tests__/buildContextVars.test.ts`. Como `getUpstreamTypes`/`buildContextVars` hoje não são exportadas (são funções locais do módulo `FlowConfigPanel.tsx`), o Step 3 abaixo também as torna `export` — sem isso este teste não compila.

```ts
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
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `npm run test -- buildContextVars`
Expected: FAIL — `getUpstreamNodes` não existe, `buildContextVars`/`getUpstreamTypes` não são exportadas.

- [ ] **Step 3: Reescrever `getUpstreamTypes`/`buildContextVars` em `FlowConfigPanel.tsx`**

Substitua o bloco atual (linhas 52-76):

```ts
function getUpstreamTypes(nodeId: string, nodes: FlowNode[], edges: FlowEdge[]): Set<string> {
  const types = new Set<string>()
  const visited = new Set<string>()
  const queue = [nodeId]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    for (const edge of edges) {
      if (edge.target === current) {
        const up = nodes.find(n => n.id === edge.source)
        if (up) {
          types.add(String(up.type))
          queue.push(up.id)
        }
      }
    }
  }
  return types
}

function buildContextVars(nodeId: string, nodes: FlowNode[], edges: FlowEdge[]): FlowVar[] {
  const upstream = getUpstreamTypes(nodeId, nodes, edges)
  return upstream.has('ai_agent') ? [...LEAD_VARS, ...AI_VARS] : LEAD_VARS
}
```

por:

```ts
export function getUpstreamNodes(nodeId: string, nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  const result: FlowNode[] = []
  const visited = new Set<string>([nodeId])
  const queue = [nodeId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const edge of edges) {
      if (edge.target === current) {
        const up = nodes.find(n => n.id === edge.source)
        if (up && !visited.has(up.id)) {
          visited.add(up.id)
          result.push(up)
          queue.push(up.id)
        }
      }
    }
  }
  return result
}

// Campos conhecidos e úteis no `output` gravado pelo motor por tipo de nó (ver flow-processor/index.ts nodesLog.push).
const NODE_OUTPUT_FIELDS: Partial<Record<string, Array<{ field: string; label: string }>>> = {
  ai_agent: [{ field: 'ai_response', label: 'Resposta da IA' }],
}
function actionOutputFields(resource: unknown): Array<{ field: string; label: string }> {
  return resource === 'http'
    ? [{ field: 'status', label: 'Status HTTP' }, { field: 'body', label: 'Corpo da resposta' }]
    : []
}

export function buildContextVars(nodeId: string, nodes: FlowNode[], edges: FlowEdge[]): FlowVar[] {
  const upstreamNodes = getUpstreamNodes(nodeId, nodes, edges)
  const upstreamTypes = new Set(upstreamNodes.map(n => String(n.type)))
  const base = upstreamTypes.has('ai_agent') ? [...LEAD_VARS, ...AI_VARS] : LEAD_VARS

  const nodeVars: FlowVar[] = []
  for (const up of upstreamNodes) {
    const alias = String((up.data as Record<string, unknown> | undefined)?.alias ?? '')
    if (!alias) continue
    const fields = up.type === 'action'
      ? actionOutputFields((up.data as Record<string, unknown> | undefined)?.resource)
      : NODE_OUTPUT_FIELDS[String(up.type)] ?? []
    for (const { field, label } of fields) {
      nodeVars.push({ token: `{no:${alias}.${field}}`, label: `${label} (${alias})` })
    }
  }

  return [...base, ...nodeVars]
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `npm run test -- buildContextVars`
Expected: 6 testes passando.

- [ ] **Step 5: Ampliar `prevNodeOutputs` para cobrir todos os nós a montante (não só predecessor direto)**

Em `FlowConfigPanel.tsx`, substitua o bloco (linhas 222-244):

```ts
  // ---- Dados do nó anterior (último run bem-sucedido) ----
  const predecessorIds = selectedNode
    ? edges.filter(e => e.target === selectedNode.id).map(e => e.source)
    : []

  const { data: prevNodeOutputs } = useQuery({
    queryKey: ['flow-prev-outputs', flowId, selectedNode?.id],
    enabled: !!flowId && !!selectedNode && predecessorIds.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const { data: run } = await supabase
        .from('flow_automation_runs')
        .select('nodes_log')
        .eq('flow_id', flowId!)
        .eq('status', 'success')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (!run?.nodes_log) return []
      const logs = run.nodes_log as Array<{ node_id: string; type: string; output?: Record<string, unknown> }>
      return logs.filter(l => predecessorIds.includes(l.node_id) && l.output)
    },
  })
```

por:

```ts
  // ---- Dados dos nós a montante (último run bem-sucedido) ----
  const upstreamNodes = selectedNode ? getUpstreamNodes(selectedNode.id, nodes, edges) : []
  const upstreamIds = upstreamNodes.map(n => n.id)

  const { data: prevNodeOutputs } = useQuery({
    queryKey: ['flow-prev-outputs', flowId, selectedNode?.id, upstreamIds.join(',')],
    enabled: !!flowId && !!selectedNode && upstreamIds.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const { data: run } = await supabase
        .from('flow_automation_runs')
        .select('nodes_log')
        .eq('flow_id', flowId!)
        .eq('status', 'success')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (!run?.nodes_log) return []
      const logs = run.nodes_log as Array<{ node_id: string; type: string; output?: Record<string, unknown> }>
      return logs
        .filter(l => upstreamIds.includes(l.node_id) && l.output)
        .map(l => ({ ...l, alias: String((upstreamNodes.find(n => n.id === l.node_id)?.data as Record<string, unknown> | undefined)?.alias ?? '') }))
    },
  })
```

- [ ] **Step 6: Corrigir `PrevNodeOutputPanel` para emitir `{no:alias.campo}` em vez de `{campo}`**

Substitua a assinatura e o corpo relevante do componente (linhas 505-556):

```tsx
function PrevNodeOutputPanel({
  outputs,
}: {
  outputs: Array<{ node_id: string; type: string; alias?: string; output?: Record<string, unknown> }>
}) {
  const [copied, setCopied] = useState<string | null>(null)

  function copyVar(token: string) {
    navigator.clipboard.writeText(token).catch(() => {})
    setCopied(token)
    setTimeout(() => setCopied(null), 1800)
  }

  return (
    <div className="border border-dashed border-slate-200 rounded-lg overflow-hidden">
      <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-1.5">
        <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
          Dados dos nós anteriores
        </span>
        <span className="text-[10px] text-slate-400">• clique para copiar</span>
      </div>
      <div className="p-3 flex flex-col gap-3">
        {outputs.map((item) => (
          <div key={item.node_id}>
            <p className="text-[10px] font-medium text-slate-400 uppercase tracking-wide mb-1.5">
              {NODE_TYPE_LABEL[item.type] ?? item.type}{item.alias ? ` (${item.alias})` : ''}
            </p>
            <div className="flex flex-col gap-1">
              {item.alias && Object.entries(item.output ?? {}).map(([key, val]) => {
                const token = `{no:${item.alias}.${key}}`
                const preview = typeof val === 'string'
                  ? val.slice(0, 80) + (val.length > 80 ? '…' : '')
                  : JSON.stringify(val).slice(0, 80)
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => copyVar(token)}
                    className="flex items-start gap-2 text-left px-2 py-1.5 rounded-md hover:bg-violet-50 border border-transparent hover:border-violet-200 transition-colors group"
                    title={`Copiar ${token}`}
                  >
                    <span className="shrink-0 font-mono text-[11px] text-violet-700 font-semibold mt-0.5 group-hover:text-violet-800">
                      {copied === token ? '✓ copiado' : token}
                    </span>
                    <span className="text-[10px] text-slate-400 leading-relaxed break-all">
                      {preview}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
```

(A única mudança estrutural: `outputs` ganha `alias?: string`; `copyVar` recebe o token já pronto em vez de montá-lo internamente a partir de `key`; nós sem alias ainda definido — não deveria acontecer para os tipos elegíveis, mas é defensivo — não renderizam chips quebrados.)

- [ ] **Step 7: Adicionar `VarChips` aos 3 campos que hoje não têm (URL da ação HTTP, assunto do email, URL do `http_tool`)**

Em `FlowConfigPanel.tsx`, na URL da ação HTTP (~linha 1288-1297), adicione um `ref` e o `VarChips` logo abaixo do `<input>`, seguindo exatamente o padrão já usado no campo de mensagem do WhatsApp (linhas 1200-1215): declare `const httpUrlRef = useRef<HTMLInputElement>(null)` no topo do componente que contém esse campo, passe `ref={httpUrlRef}` ao `<input>` da URL, e logo abaixo:

```tsx
<VarChips fieldRef={httpUrlRef} onInsert={(val) => patchPayload({ url: val })} vars={contextVars} />
```

Repita o mesmo padrão para o assunto do email (`emailSubjectRef`, `patchPayload({ subject: val })`).

Em `src/components/features/flow-editor/HttpToolConfigPanel.tsx:127-139` (URL do `http_tool`), aplique o mesmo padrão: `useRef<HTMLInputElement>(null)`, `ref` no `<input>`, `<VarChips fieldRef={...} onInsert={(val) => patchPayload({ url: val })} vars={vars} />` logo abaixo — usando a prop `vars` já recebida pelo componente (mesma usada pelos outros campos deste arquivo).

- [ ] **Step 8: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde.

- [ ] **Step 9: Commit**

```bash
git add src/components/features/flow-editor/FlowConfigPanel.tsx src/components/features/flow-editor/HttpToolConfigPanel.tsx src/components/features/flow-editor/__tests__/buildContextVars.test.ts
git commit -m "feat(fluxos-plus): picker de variaveis cobre todos os nos a montante com token {no:alias.campo}"
```

---

### Task 4: Deploy manual guiado do `flow-processor`

**Files:** nenhum (tarefa operacional, não gera commit de código).

**Interfaces:** Consome o resultado das Tarefas 1-3 já commitadas em `main`.

Esta tarefa é executada pelo controller (humano + IA), **não** por um subagente implementador — envolve credenciais e uma Edge Function em produção. Cada comando abaixo é confirmado com o usuário antes de rodar; nenhum é automatizado.

- [ ] **Step 1: Ler o runbook**

Abrir `Acessos/Servidor VPS.md` e `Acessos/Easypanel.md`, confirmar o procedimento atual de deploy de Edge Functions (pode ter passos específicos deste projeto que não estão neste plano).

- [ ] **Step 2: Backup/registro do estado atual**

Antes de sobrescrever `flow-processor` em produção, registrar (copiar para um arquivo local temporário, não commitado) a versão atualmente deployada — via SSH, algo como `cat` do arquivo atual no volume do container, ou export via painel do Supabase self-hosted — para permitir rollback manual se necessário. O comando exato depende do runbook lido no Step 1.

- [ ] **Step 3: Deploy do `flow-processor` atualizado**

Seguir o procedimento do runbook (tipicamente: copiar `supabase/functions/flow-processor/index.ts` e o novo `tokens.ts` para o servidor via SSH/SCP, e reiniciar/recarregar a função no Supabase self-hosted). Confirmar com o usuário o comando exato antes de executar, especialmente qualquer restart de serviço.

- [ ] **Step 4: Smoke test manual em produção (ou staging, se existir)**

Seguindo o roteiro do spec (`docs/superpowers/specs/2026-07-18-fluxos-plus-redesign-design.md`, seção Verificação): montar um fluxo real HTTP → IF → WhatsApp usando um token `{no:http1.body.campo}` em algum campo, disparar manualmente, e confirmar no `flow_automation_runs.nodes_log` que o token foi resolvido corretamente (não aparece mais como texto literal `{no:...}` no `input` do nó que o usa). Confirmar também que um fluxo já existente e salvo, usando apenas os tokens antigos (`{nome}` etc), continua funcionando sem alteração — validação direta do Global Constraint de zero-quebra.

- [ ] **Step 5: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão da Fase 3, incluindo o resultado do smoke test do Step 4 e a confirmação de que o deploy foi bem-sucedido.
