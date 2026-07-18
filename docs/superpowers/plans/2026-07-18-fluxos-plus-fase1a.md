# Fluxos Plus — Fase 1a: Limpeza + Fundação Visual (tema, canvas, dark mode, viewport) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remover código morto/quebrado do editor Fluxos Plus e construir a fundação visual (tokens de tema, animação de execução no nó, canvas com dark mode, edges bezier, busca na paleta, persistência de viewport) sobre a qual a Fase 1b (redesenho de cada tipo de nó) será construída.

**Architecture:** Nenhuma mudança de arquitetura de estado — o grafo continua vivendo em `useNodesState`/`useEdgesState` do React Flow dentro de `FlowEditor.tsx`. Este plano adiciona uma camada de tokens de design (`theme.ts`) e uma folha de estilos dedicada (`canvas.css`) consumidas pelos componentes existentes, remove três trechos de código morto/quebrado (frontend ×2, motor ×1), e faz o canvas/paleta/toolbar responderem ao dark mode do app via classes `dark:` do Tailwind (padrão já usado em `ActionNode.tsx`/`TriggerNode.tsx`, só não aplicado no canvas/paleta/toolbar hoje).

**Tech Stack:** React 18 + TypeScript, `@xyflow/react` v12.11 (React Flow), Tailwind CSS (dark mode via classe, já usado em `dark:` variants nos nós), Vitest para testes unitários, Supabase Edge Functions (Deno) para o motor `flow-processor`.

## Global Constraints

- Não adicionar nenhum tipo de nó novo — só limpeza e redesign do que já existe (spec: `docs/superpowers/specs/2026-07-18-fluxos-plus-redesign-design.md`).
- Nenhuma migration de banco necessária nesta fase — só código de frontend e a edge function `flow-processor`.
- O ambiente é self-hosted: deploy de Edge Functions é manual via SSH (runbook em `Acessos/Servidor VPS.md`). A Task 3 (motor) NÃO deve ser deployada automaticamente por este plano — só editada e commitada; o deploy manual é decisão do usuário fora deste plano.
- Não existe harness de teste automatizado para as Edge Functions Deno deste repositório (só `validateFlow.test.ts` no frontend, via Vitest). A verificação da Task 3 é por leitura de código + `deno check` (se disponível) — não há teste automatizado a escrever ali.
- Framework de teste do frontend: Vitest (`npm run test` = `vitest run`). Lint: `npm run lint` = `eslint .`.
- Sem infraestrutura de Storybook/preview isolado de componentes — verificação visual das tasks de UI é feita rodando `npm run dev` e navegando manualmente até Automações → aba "Fluxos PLUS" (usuário precisa ser admin de uma org).

---

## Task 1: Remover operação "Qualificar com IA" (qualify_ai) do frontend

Essa operação aparece no dropdown de ações de lead mas sempre lança erro em runtime no motor (nunca foi implementada). Remove-la do frontend impede que o usuário a selecione; o motor mantém o erro explícito para fluxos antigos que já a tenham salva.

**Files:**
- Modify: `src/components/features/flow-editor/types.ts:78-89` (tipo `LeadOperation`)
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx:81-93` (`LEAD_OPERATIONS`)
- Modify: `src/components/features/flow-editor/nodes/ActionNode.tsx:47-59` e `:73-85` (mapas `getOperationLabel`/`getOperationIcon`)

**Interfaces:**
- Consumes: nada de tarefas anteriores.
- Produces: `LeadOperation` sem `'qualify_ai'` — qualquer código que remonte a compilar contra esse tipo passa a ser um erro de compilação caso ainda referencie o valor (é a garantia de que a limpeza foi completa).

- [ ] **Step 1: Remover `qualify_ai` do tipo `LeadOperation`**

Em `src/components/features/flow-editor/types.ts`, o tipo hoje é:

```typescript
export type LeadOperation =
  | 'update_field'
  | 'change_status'
  | 'update_score'
  | 'add_note'
  | 'favorite'
  | 'unfavorite'
  | 'add_tag'
  | 'remove_tag'
  | 'assign_to_group'
  | 'remove_from_group'
  | 'qualify_ai'
```

Remova a linha `| 'qualify_ai'`, ficando:

```typescript
export type LeadOperation =
  | 'update_field'
  | 'change_status'
  | 'update_score'
  | 'add_note'
  | 'favorite'
  | 'unfavorite'
  | 'add_tag'
  | 'remove_tag'
  | 'assign_to_group'
  | 'remove_from_group'
```

- [ ] **Step 2: Rodar o type-check para ver o erro esperado em `FlowConfigPanel.tsx`**

Run: `npx tsc --noEmit`
Expected: FAIL — erro em `src/components/features/flow-editor/FlowConfigPanel.tsx` na linha do objeto `LEAD_OPERATIONS`, algo como `Type '"qualify_ai"' is not assignable to type 'LeadOperation'`.

- [ ] **Step 3: Remover a entrada de `LEAD_OPERATIONS`**

Em `src/components/features/flow-editor/FlowConfigPanel.tsx`, o array hoje é:

```typescript
const LEAD_OPERATIONS: { value: LeadOperation; label: string }[] = [
  { value: 'change_status', label: 'Mudar status' },
  { value: 'add_tag', label: 'Adicionar tag' },
  { value: 'remove_tag', label: 'Remover tag' },
  { value: 'add_note', label: 'Adicionar nota' },
  { value: 'update_score', label: 'Atualizar score' },
  { value: 'update_field', label: 'Atualizar campo' },
  { value: 'assign_to_group', label: 'Adicionar a grupo' },
  { value: 'remove_from_group', label: 'Remover de grupo' },
  { value: 'favorite', label: 'Favoritar' },
  { value: 'unfavorite', label: 'Desfavoritar' },
  { value: 'qualify_ai', label: 'Qualificar com IA' },
]
```

Remova a última linha, ficando:

```typescript
const LEAD_OPERATIONS: { value: LeadOperation; label: string }[] = [
  { value: 'change_status', label: 'Mudar status' },
  { value: 'add_tag', label: 'Adicionar tag' },
  { value: 'remove_tag', label: 'Remover tag' },
  { value: 'add_note', label: 'Adicionar nota' },
  { value: 'update_score', label: 'Atualizar score' },
  { value: 'update_field', label: 'Atualizar campo' },
  { value: 'assign_to_group', label: 'Adicionar a grupo' },
  { value: 'remove_from_group', label: 'Remover de grupo' },
  { value: 'favorite', label: 'Favoritar' },
  { value: 'unfavorite', label: 'Desfavoritar' },
]
```

- [ ] **Step 4: Remover as entradas de `qualify_ai` nos mapas de `ActionNode.tsx`**

Em `src/components/features/flow-editor/nodes/ActionNode.tsx`, dentro de `getOperationLabel`, o objeto `lead` do `map` hoje termina com:

```typescript
    lead: {
      update_field: 'Atualizar Campo',
      change_status: 'Mudar Status',
      update_score: 'Atualizar Score',
      add_note: 'Adicionar Nota',
      favorite: 'Favoritar',
      unfavorite: 'Desfavoritar',
      add_tag: 'Adicionar Tag',
      remove_tag: 'Remover Tag',
      assign_to_group: 'Adicionar a Grupo',
      remove_from_group: 'Remover de Grupo',
      qualify_ai: 'Qualificar com IA',
    },
```

Remova a linha `qualify_ai: 'Qualificar com IA',`. Faça o mesmo dentro de `getOperationIcon`, onde o objeto `lead` termina com:

```typescript
    lead: {
      update_field: PencilSimple,
      change_status: ArrowsClockwise,
      update_score: Gauge,
      add_note: ChatText,
      favorite: Star,
      unfavorite: Star,
      add_tag: Plus,
      remove_tag: Trash,
      assign_to_group: UsersThree,
      remove_from_group: UsersThree,
      qualify_ai: Lightning,
    },
```

Remova a linha `qualify_ai: Lightning,`. O import `Lightning` de `@phosphor-icons/react` no topo do arquivo (linha 5) fica agora sem uso — remova `Lightning` da lista de imports desse arquivo também (mantendo os demais ícones importados).

- [ ] **Step 5: Rodar type-check, lint e testes — devem passar**

Run: `npx tsc --noEmit && npm run lint && npm run test`
Expected: PASS em todos (sem erros de tipo, sem warning de import não usado, suíte de testes existente — `validateFlow.test.ts` — continua verde, pois não referencia `qualify_ai`).

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/types.ts src/components/features/flow-editor/FlowConfigPanel.tsx src/components/features/flow-editor/nodes/ActionNode.tsx
git commit -m "fix(fluxos-plus): remover operacao qualify_ai do frontend (sempre falhava em runtime)"
```

---

## Task 2: Remover opções "Em breve" mortas do seletor de sub-nós do Agente de IA

`PortNodeSelectorPanel.tsx` lista memória Postgres/Redis e ferramenta "Código" como desabilitadas ("Em breve"), sem handler. Remove-las simplifica a UI para só mostrar o que funciona.

**Files:**
- Modify: `src/components/features/flow-editor/PortNodeSelectorPanel.tsx` (arquivo inteiro, 152 linhas)

**Interfaces:**
- Consumes: nada.
- Produces: `PortNodeSelectorPanel` sem o dicionário `COMING_SOON` nem a renderização de itens desabilitados — próximo consumidor (Fase 1b, ao redesenhar este painel) não depende de nada aqui além do componente exportado `PortNodeSelectorPanel` continuar aceitando as mesmas `Props` (`portType`, `onSelect`, `onClose`).

- [ ] **Step 1: Remover o dicionário `COMING_SOON` e seu uso**

Em `src/components/features/flow-editor/PortNodeSelectorPanel.tsx`, remova o bloco (linhas 20-28):

```typescript
const COMING_SOON: Record<string, Array<{ id: string; label: string; description: string }>> = {
  memory: [
    { id: 'postgres', label: 'Supabase / Postgres', description: 'Histórico persistente no banco Postgres' },
    { id: 'redis', label: 'Redis', description: 'Histórico em memória Redis' },
  ],
  tools: [
    { id: 'code', label: 'Código', description: 'Executar código JavaScript' },
  ],
}
```

Remova também a linha que o consome dentro do componente (linha 35):

```typescript
  const comingSoonItems = COMING_SOON[portType] ?? []
```

- [ ] **Step 2: Remover os dois blocos `{comingSoonItems.map(...)}`**

Dentro do bloco `{portType === 'tools' && (...)}`, remova o trecho (linhas 97-110):

```typescript
              {comingSoonItems.map((opt) => (
                <div
                  key={opt.id}
                  className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/30 border border-slate-700/30 opacity-40"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{opt.label}</p>
                    <p className="text-[10px] text-slate-400">{opt.description}</p>
                  </div>
                  <span className="ml-auto text-[9px] text-slate-500 uppercase tracking-wider shrink-0 border border-slate-600 rounded px-1.5 py-0.5">
                    Em breve
                  </span>
                </div>
              ))}
```

E o bloco idêntico dentro de `{portType === 'memory' && (...)}` (linhas 131-144).

- [ ] **Step 3: Rodar type-check e lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS — sem variável `comingSoonItems`/`COMING_SOON` órfã, sem erro de tipo.

- [ ] **Step 4: Verificação visual manual**

Run: `npm run dev`

Abra o app, faça login como admin, vá em Automações → aba "Fluxos PLUS", abra (ou crie) um fluxo, adicione um nó "Agente de IA" e clique no "+" da porta "Ferramentas" e depois da porta "Memória".
Expected: só aparecem as opções funcionais ("HTTP Request" em Ferramentas; "Memória Simples" em Memória) — nenhum item cinza "Em breve".

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/PortNodeSelectorPanel.tsx
git commit -m "fix(fluxos-plus): remover opcoes 'Em breve' mortas do seletor de sub-nos do Agente IA"
```

---

## Task 3: Remover caminho legado de execução de IA no motor (`flow-processor`)

`executeActionNode` tem um branch `resource === 'ai_agent'` que duplica (de forma mais simples e sem alguns hardenings) o que `executeAiAgentNode` já faz para o node dedicado "Agente de IA". Este branch só é alcançado por fluxos antigos que configuraram IA como `resource` de um node genérico `action` — formato que a UI não permite criar há tempos. Substituímos por um erro explícito (mesmo padrão do `qualify_ai`), em vez de silenciosamente reportar sucesso sem fazer nada.

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts:870-957`

**Interfaces:**
- Consumes: nada.
- Produces: nenhuma mudança de assinatura — `executeActionNode` continua com a mesma assinatura; só o corpo do branch `ai_agent` muda.

- [ ] **Step 1: Ler o branch atual para confirmar os limites exatos**

O branch vai da linha 870 (`} else if (resource === 'ai_agent') {`) até a linha 957 (`}` que fecha o `else if`), logo antes do fallback `nodesLog.push(...)` da linha 959 que serve para qualquer `resource` não tratado explicitamente. O conteúdo atual entre as linhas 871 e 956 faz: resolve credencial/modelo, valida credencial via `get_ai_agent_key`, carrega histórico opcional, chama `callAiProvider`, salva histórico, grava `lead.ai_response`/`lead.ai_model`, loga sucesso, `return`.

- [ ] **Step 2: Substituir o branch inteiro por um erro explícito**

Troque o bloco (linha 870 até 957):

```typescript
    } else if (resource === 'ai_agent') {
      const credentialId = String(payload.credential_id ?? '')
      const provider = String(payload.provider ?? 'anthropic')
      const modelId = String(payload.model_id ?? '')
      const systemPrompt = interpolate(String(payload.system_prompt ?? ''))
      const userMessage = interpolate(String(payload.user_message ?? lead.name ?? ''))
      if (!userMessage.trim()) throw new Error('Mensagem do usuário está vazia — configure o campo "Mensagem do lead" no nó')
      const MAX_AI_HISTORY_TURNS = 20
      const useHistory = payload.use_history === true
      const maxHistoryTurns = Math.min(Number(payload.max_history_turns ?? 10), MAX_AI_HISTORY_TURNS)
      const maxTokens = Math.min(Number(payload.max_tokens ?? 1000), 4000)
      const temperature = Math.max(0, Math.min(1, Number(payload.temperature ?? 0.7)))
      const timeoutSec = Math.min(Number(payload.timeout_sec ?? 30), 60)

      if (!credentialId) throw new Error('Credencial de IA não configurada no nó')
      if (!modelId) throw new Error('Modelo de IA não configurado no nó')

      // Validate credential belongs to this org — prevents cross-org key use
      const { data: apiKeyData } = await supabase.rpc('get_ai_agent_key', {
        p_credential_id: credentialId,
        p_org_id: orgId,
      })
      if (!apiKeyData) throw new Error('Credencial não encontrada para esta organização')

      // Load history only when enabled — by default each run is independent
      const history = useHistory
        ? await loadAiHistory(supabase, orgId, flowId, node.id, lead.id ?? null, maxHistoryTurns)
        : []

      // Call provider with timeout — each node gets its own AbortController
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)

      let aiResult: { text: string; model: string; tokens: number }
      try {
        aiResult = await callAiProvider({
          provider,
          modelId,
          apiKey: apiKeyData as string,
          systemPrompt: buildSystemPrompt(systemPrompt),
          history,
          userMessage,
          maxTokens,
          temperature,
          signal: controller.signal,
        })
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          throw new Error(`AI Agent timeout após ${timeoutSec}s`)
        }
        throw err
      } finally {
        clearTimeout(timer)
      }

      if (!aiResult.text.trim()) {
        throw new Error(`${provider} retornou resposta vazia`)
      }

      // Save history only when enabled
      if (useHistory) {
        await saveAiHistory(supabase, orgId, flowId, node.id, lead.id ?? null, userMessage, aiResult.text, aiResult.tokens, maxHistoryTurns)
      }

      // Make ai_response available as a flow variable for downstream nodes
      // We store it in lead context so interpolate() can use it in subsequent nodes
      // Note: {ai_response} and {ai_model} tokens are injected into the lead object
      if (lead && typeof lead === 'object') {
        (lead as Record<string, unknown>).ai_response = aiResult.text
        ;(lead as Record<string, unknown>).ai_model = aiResult.model
      }

      // Log — NEVER include apiKey in nodesLog output
      nodesLog.push({
        node_id: node.id,
        type: 'action',
        status: 'success',
        duration_ms: Date.now() - nodeStart,
        input: sanitizeIO({ provider, model: modelId, system_prompt: systemPrompt, user_message: userMessage, history_turns: history.length }),
        output: {
          resource: 'ai_agent',
          model: aiResult.model,
          tokens_used: aiResult.tokens,
          ai_response: truncateStr(aiResult.text),
        },
      })
      return
    }
```

por:

```typescript
    } else if (resource === 'ai_agent') {
      // Caminho legado removido (2026-07-18): configurar IA como resource de um node
      // "action" genérico não é mais suportado. Use o node dedicado "Agente de IA"
      // (tipo `ai_agent`, executado por executeAiAgentNode).
      throw new Error('ai_agent via node de ação não é mais suportado — use o node dedicado "Agente de IA"')
    }
```

- [ ] **Step 3: Verificar que `callAiProvider`, `loadAiHistory`, `saveAiHistory`, `buildSystemPrompt` continuam usados**

Run (a partir da raiz do repo):
```bash
grep -n "callAiProvider\|loadAiHistory\|saveAiHistory\|buildSystemPrompt" supabase/functions/flow-processor/index.ts supabase/functions/flow-processor/ai-agent-handler.ts
```
Expected: cada uma dessas funções ainda aparece chamada dentro de `executeAiAgentNode` (o caminho moderno, não tocado por esta task) — nenhuma fica órfã, então nenhum import precisa ser removido.

- [ ] **Step 4: Verificar sintaticamente o arquivo**

Run: `npx deno check supabase/functions/flow-processor/index.ts` (se o Deno CLI estiver instalado localmente); se não estiver disponível, revisar manualmente que o bloco substituído mantém o balanceamento de chaves do `if/else if` (a linha `} else if (resource === 'ai_agent') {` abre um bloco que agora só contém o `throw` e fecha com `}`, idêntico à estrutura anterior — só o corpo interno mudou).
Expected: sem erros de sintaxe/tipo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "fix(fluxos-plus): remover execucao de IA legada via resource=ai_agent no motor"
```

Nota: este commit NÃO deve ser deployado automaticamente — deploy do `flow-processor` é manual via SSH (ver `Acessos/Servidor VPS.md`), e cabe ao usuário decidir quando fazer o deploy.

---

## Task 4: Criar `flow-editor/theme.ts` com os tokens de design

Consolida num único lugar as cores por categoria/resource de nó e por estado de execução, hoje espalhadas como constantes locais (`ACCENT`, `RESOURCE_ACCENT`) em cada arquivo de nó. A Fase 1b vai consumir esses tokens ao redesenhar cada nó; esta task só cria e testa o arquivo.

**Files:**
- Create: `src/components/features/flow-editor/theme.ts`
- Test: `src/components/features/flow-editor/__tests__/theme.test.ts`

**Interfaces:**
- Consumes: `ActionResource` (de `types.ts`), `ACTION_RESOURCES`/`TRIGGER_NODES`/`LOGIC_NODES` (de `types.ts`) para o teste de cobertura.
- Produces: `NODE_ACCENT: Record<ActionResource | 'trigger' | 'logic_if' | 'logic_switch' | 'logic_delay' | 'ai_agent', string>` (cor hex por categoria), `RUN_STATE_COLOR: Record<NodeRunStatus, string>` (de `FlowRunContext.ts`), `NODE_RADIUS = 20` (px), `TRIGGER_RADIUS = '9999px 20px 20px 9999px'` (border-radius assimétrico), `SELECTED_RING_ALPHA = '45'` (sufixo hex de alpha usado hoje em `NodeCard.tsx`). Estes nomes exatos serão importados pela Fase 1b.

- [ ] **Step 1: Escrever o teste de cobertura dos tokens**

Crie `src/components/features/flow-editor/__tests__/theme.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { NODE_ACCENT, RUN_STATE_COLOR, NODE_RADIUS, TRIGGER_RADIUS } from '../theme'
import { ACTION_RESOURCES } from '../types'
import type { NodeRunStatus } from '../FlowRunContext'

describe('theme — NODE_ACCENT', () => {
  it('tem uma cor para cada resource de ação declarado em ACTION_RESOURCES', () => {
    for (const r of ACTION_RESOURCES) {
      expect(NODE_ACCENT[r.resource]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('tem cor para trigger, ai_agent e os três tipos de lógica', () => {
    expect(NODE_ACCENT.trigger).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.ai_agent).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.logic_if).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.logic_switch).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NODE_ACCENT.logic_delay).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe('theme — RUN_STATE_COLOR', () => {
  const statuses: NodeRunStatus[] = ['running', 'success', 'error', 'skipped', 'pending']
  it('tem uma cor para cada status de execução possível', () => {
    for (const s of statuses) {
      expect(RUN_STATE_COLOR[s]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('theme — dimensões', () => {
  it('define o raio padrão e o raio assimétrico de trigger', () => {
    expect(NODE_RADIUS).toBe(20)
    expect(TRIGGER_RADIUS).toBe('9999px 20px 20px 9999px')
  })
})
```

- [ ] **Step 2: Rodar o teste para confirmar que falha (arquivo `theme.ts` não existe)**

Run: `npx vitest run src/components/features/flow-editor/__tests__/theme.test.ts`
Expected: FAIL com erro de módulo não encontrado (`Cannot find module '../theme'`).

- [ ] **Step 3: Criar `theme.ts` com os tokens**

Crie `src/components/features/flow-editor/theme.ts`:

```typescript
import type { ActionResource } from './types'
import type { NodeRunStatus } from './FlowRunContext'

// ============================================================
// Cor de destaque por categoria/resource de node
// (consolida as constantes ACCENT/RESOURCE_ACCENT hoje duplicadas
// em cada arquivo nodes/*.tsx)
// ============================================================

export const NODE_ACCENT: Record<ActionResource | 'trigger' | 'logic_if' | 'logic_switch' | 'logic_delay', string> = {
  trigger: '#f59e0b',
  lead: '#3b82f6',
  tag: '#3b82f6',
  group: '#3b82f6',
  campaign: '#8b5cf6',
  whatsapp: '#22c55e',
  email: '#0ea5e9',
  http: '#06b6d4',
  ai_agent: '#8b5cf6',
  logic_if: '#7c3aed',
  logic_switch: '#7c3aed',
  logic_delay: '#64748b',
}

// ============================================================
// Cor por estado de execução do node
// ============================================================

export const RUN_STATE_COLOR: Record<NodeRunStatus, string> = {
  running: '#f59e0b',
  success: '#22c55e',
  error: '#ef4444',
  skipped: '#eab308',
  pending: '#3b82f6',
}

// ============================================================
// Dimensões e formas
// ============================================================

export const NODE_RADIUS = 20
export const TRIGGER_RADIUS = '9999px 20px 20px 9999px'
export const SELECTED_RING_ALPHA = '45'
```

- [ ] **Step 4: Rodar o teste — deve passar**

Run: `npx vitest run src/components/features/flow-editor/__tests__/theme.test.ts`
Expected: PASS (todos os `it` verdes).

- [ ] **Step 5: Rodar type-check e lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/theme.ts src/components/features/flow-editor/__tests__/theme.test.ts
git commit -m "feat(fluxos-plus): adicionar tokens de tema (theme.ts) para o editor de fluxos"
```

---

## Task 5: Criar `canvas.css` com a animação de execução (anel girando) e o raio assimétrico de trigger

Segue o padrão encontrado na pesquisa do n8n: o feedback de "nó em execução" é um anel de gradiente cônico girando ao redor do nó, não uma animação na edge. Tailwind sozinho não anima ângulos de gradiente (precisa de `@property`), então isso vive numa folha CSS dedicada.

**Files:**
- Create: `src/components/features/flow-editor/canvas.css`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx:15` (import da nova folha logo após o import do CSS do React Flow)

**Interfaces:**
- Consumes: nenhuma.
- Produces: classe CSS `.flow-node-running` (aplica o anel girando) e `.flow-node-trigger-shape` (aplica `border-radius: 9999px 20px 20px 9999px`), consumidas pela Fase 1b em `NodeCard.tsx`.

- [ ] **Step 1: Criar `canvas.css`**

Crie `src/components/features/flow-editor/canvas.css`:

```css
/* Anel de gradiente cônico girando — feedback visual de "nó em execução"
   (padrão adotado do n8n: a edge não anima, o nó em execução é que ganha
   este anel; ver docs/superpowers/specs/2026-07-18-fluxos-plus-redesign-design.md) */

@property --flow-gradient-angle {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}

.flow-node-running {
  position: relative;
}

.flow-node-running::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: inherit;
  z-index: -1;
  background: conic-gradient(
    from var(--flow-gradient-angle),
    transparent 0%,
    rgba(245, 158, 11, 0.85) 15%,
    transparent 30%
  );
  animation: flow-border-rotate 1.5s linear infinite;
}

@keyframes flow-border-rotate {
  to {
    --flow-gradient-angle: 360deg;
  }
}

/* Raio assimétrico dos nós de gatilho — cantos esquerdos bem arredondados,
   formato "meio-pílula" que diferencia triggers de ações à primeira vista. */
.flow-node-trigger-shape {
  border-radius: 9999px 20px 20px 9999px !important;
}
```

- [ ] **Step 2: Importar a folha em `FlowEditor.tsx`**

Em `src/components/features/flow-editor/FlowEditor.tsx`, logo após a linha 15 (`import '@xyflow/react/dist/style.css'`), adicione:

```typescript
import './canvas.css'
```

- [ ] **Step 3: Rodar o build para confirmar que o CSS é processado sem erro**

Run: `npm run build`
Expected: PASS — build do Vite conclui sem erro de CSS (o `@property` é sintaticamente válido CSS puro, não depende de nenhum plugin PostCSS especial).

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/canvas.css src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): adicionar canvas.css com animacao de execucao e formato de trigger"
```

---

## Task 6: Redesenhar `NodeCard.tsx` para consumir os tokens de tema e o novo raio

`NodeCard.tsx` é o wrapper visual compartilhado por 5 dos 9 tipos de nó (Trigger, Action, If, Switch, Delay — os 4 restantes: LlmModel/HttpTool/SimpleMemory/AiAgent têm markup próprio e serão tratados na Fase 1b). Esta task atualiza só o wrapper; a Fase 1b aplica as mudanças visuais internas de cada nó.

**Files:**
- Modify: `src/components/features/flow-editor/nodes/NodeCard.tsx` (arquivo inteiro, 53 linhas)

**Interfaces:**
- Consumes: `NODE_RADIUS`, `SELECTED_RING_ALPHA` de `./theme` (Task 4); `nodeRunRing` de `../FlowRunContext` deixa de ser usado para o estado `running` (que passa a usar a classe `.flow-node-running` de `canvas.css`, Task 5) mas continua usado para `success`/`error`/demais estados.
- Produces: `NodeCard` ganha uma nova prop opcional `shape?: 'default' | 'trigger'` (default `'default'`) que aplica a classe `.flow-node-trigger-shape` quando `'trigger'`. Assinatura pública (`accentColor`, `selected`, `runStatus`, `children`, `minWidth`, `maxWidth`, `style`, `className`) permanece — só adiciona `shape`. A Fase 1b (TriggerNode.tsx) vai passar `shape="trigger"`.

- [ ] **Step 1: Reescrever `NodeCard.tsx`**

Substitua o conteúdo de `src/components/features/flow-editor/nodes/NodeCard.tsx` por:

```typescript
// src/components/features/flow-editor/nodes/NodeCard.tsx
import type { ReactNode, CSSProperties } from 'react'
import { nodeRunRing } from '../FlowRunContext'
import type { NodeRunStatus } from '../FlowRunContext'
import { NODE_RADIUS, SELECTED_RING_ALPHA } from '../theme'

type NodeCardProps = {
  accentColor: string
  selected?: boolean
  runStatus?: NodeRunStatus | null
  shape?: 'default' | 'trigger'
  children: ReactNode
  minWidth?: number
  maxWidth?: number
  style?: CSSProperties
  className?: string
}

export function NodeCard({
  accentColor,
  selected,
  runStatus,
  shape = 'default',
  children,
  minWidth = 180,
  maxWidth = 240,
  style,
  className,
}: NodeCardProps) {
  const isRunning = runStatus === 'running'
  // Para estados que não sejam "running", mantém o anel estático existente;
  // "running" agora usa o anel de gradiente girando de canvas.css (mais fiel
  // ao padrão n8n de feedback de execução no próprio nó).
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''
  const shapeClass = shape === 'trigger' ? 'flow-node-trigger-shape' : ''

  return (
    <div
      className={`
        relative rounded-[20px]
        bg-white/92 dark:bg-slate-900/90
        border border-slate-200/70 dark:border-slate-700/60
        transition-all duration-150
        ${ringClass}
        ${shapeClass}
        ${isRunning ? 'flow-node-running' : ''}
        ${className ?? ''}
      `}
      style={{
        minWidth,
        maxWidth,
        borderRadius: shape === 'trigger' ? undefined : NODE_RADIUS,
        borderLeft: `3px solid ${accentColor}`,
        boxShadow: selected
          ? `0 0 0 2px ${accentColor}${SELECTED_RING_ALPHA}, 0 8px 32px rgba(0,0,0,0.14), inset 0 1px 0 rgba(255,255,255,0.7)`
          : `0 2px 14px rgba(0,0,0,0.07), 0 1px 0 rgba(255,255,255,0.65)`,
        ...(selected ? { filter: `drop-shadow(0 0 8px ${accentColor}28)` } : {}),
        ...style,
      }}
    >
      {children}
    </div>
  )
}
```

- [ ] **Step 2: Rodar type-check e lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS.

- [ ] **Step 3: Rodar os testes existentes (garantia de não regressão)**

Run: `npm run test`
Expected: PASS — `validateFlow.test.ts` e `theme.test.ts` continuam verdes (nenhum dos dois importa `NodeCard`).

- [ ] **Step 4: Verificação visual manual**

Run: `npm run dev`

Abra Automações → "Fluxos PLUS", abra um fluxo existente com ao menos um trigger e uma ação.
Expected: os cantos dos nós (exceto o de trigger, que não usa `shape="trigger"` ainda — isso é Fase 1b) ficam visivelmente mais arredondados (20px) que antes (12px); selecionar um nó mostra o anel de destaque na cor do accent.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/nodes/NodeCard.tsx
git commit -m "feat(fluxos-plus): NodeCard consome tokens de theme.ts e ganha shape de trigger e anel de execucao"
```

---

## Task 7: Mover o badge de status (`NodeRunOverlay`) para o canto inferior direito

Hoje o badge de status (rodando/sucesso/erro/pulado/pendente) fica no canto superior direito do nó. A pesquisa do n8n confirma o canto inferior direito como convenção (reservando o canto superior para outros indicadores futuros, como validação, na Fase 2). Ajuste simples e isolado.

**Files:**
- Modify: `src/components/features/flow-editor/nodes/NodeRunOverlay.tsx` (arquivo inteiro, 52 linhas)

**Interfaces:**
- Consumes: `useFlowRun`, `NodeRunStatus` de `../FlowRunContext` (sem mudança).
- Produces: mesma assinatura pública (`NodeRunOverlay({ nodeId })`), só muda a posição CSS do badge.

- [ ] **Step 1: Trocar `-top-2.5` por `-bottom-2.5` nas 6 variantes do badge**

Em `src/components/features/flow-editor/nodes/NodeRunOverlay.tsx`, a função `Badge` tem 5 blocos de retorno condicionais (`running`, `success`, `error`, `skipped`, `pending`) mais um `return` default final — todos com uma `className` contendo `absolute -top-2.5 -right-2.5`. Troque `-top-2.5` por `-bottom-2.5` nos 6 blocos. Exemplo do bloco `running` (linhas 6-10), antes:

```typescript
      <div className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-amber-400 border-2 border-white shadow-sm flex items-center justify-center z-10">
```

depois:

```typescript
      <div className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-amber-400 border-2 border-white shadow-sm flex items-center justify-center z-10">
```

Repita a mesma troca (`-top-2.5` → `-bottom-2.5`) nos blocos `success` (linha 14), `error` (linha 21), `skipped` (linha 28), `pending` (linha 35) e no `return` default final (linha 41) — todos seguem exatamente o mesmo padrão de classe, só a cor de fundo (`bg-amber-400`/`bg-green-500`/`bg-red-500`/`bg-yellow-400`/`bg-blue-400`/`bg-slate-400`) muda entre eles.

- [ ] **Step 2: Rodar lint**

Run: `npm run lint`
Expected: PASS.

- [ ] **Step 3: Verificação visual manual**

Run: `npm run dev`, abra um fluxo, use "Executar" (manual) num fluxo com ao menos uma ação simples.
Expected: o badge de status de cada nó aparece no canto inferior direito durante/depois da animação de execução, não mais no superior direito.

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/nodes/NodeRunOverlay.tsx
git commit -m "fix(fluxos-plus): mover badge de status do no para o canto inferior direito (padrao n8n)"
```

---

## Task 8: Canvas com dark mode, edges bezier sem animação permanente, tokens de cor

Hoje o container do canvas é `bg-slate-100` fixo (sem `dark:` variant), `Controls`/`MiniMap` não têm estilo dark, as edges usam `smoothstep` e ficam permanentemente animadas (`animated: flow.enabled`) mesmo fora de execução, e as cores de edge/conexão são hex soltos no meio do componente.

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (seções: `onConnect`, `handlePortNodeSelect`, o JSX do canvas e do painel direito, linhas ~131-145, ~348-356, ~384-452)

**Interfaces:**
- Consumes: `NODE_ACCENT`, `RUN_STATE_COLOR` de `./theme` (Task 4).
- Produces: nenhuma mudança de assinatura pública de `FlowEditor` — só o JSX/estilo interno.

- [ ] **Step 1: Importar os tokens de tema**

Em `src/components/features/flow-editor/FlowEditor.tsx`, adicione ao final do bloco de imports (após a linha 35, `import type { FlowAutomation, ... } from './types'`):

```typescript
import { NODE_ACCENT } from './theme'
```

- [ ] **Step 2: Trocar `type: 'smoothstep'` por `type: 'default'` (bezier) na criação de edges dos sub-nós de IA**

Em `handlePortNodeSelect` (por volta da linha 348-356 do arquivo atual), o objeto `newEdge` tem:

```typescript
    const newEdge: FlowEdge = {
      id: `e-${newNodeId}-${nodeId}`,
      source: newNodeId,
      sourceHandle: edgeSourceHandle,
      target: nodeId,
      targetHandle: portType,
      type: 'smoothstep',
      style: { stroke: edgeColor, strokeWidth: 1.5 },
    } as FlowEdge
```

Troque `type: 'smoothstep',` por `type: 'default',` (curva bezier padrão do React Flow, consistente com o restante do canvas).

- [ ] **Step 3: Remover a animação permanente de edge ligada a `flow.enabled`**

Em `onConnect` (linha ~131-145), a chamada hoje é:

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
        return addEdge({ ...connection, animated: flow.enabled }, eds)
      })
    },
    [setEdges, flow.enabled],
  )
```

Troque `addEdge({ ...connection, animated: flow.enabled }, eds)` por `addEdge({ ...connection }, eds)` (sem a propriedade `animated`), e remova `flow.enabled` do array de dependências, ficando:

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

No JSX do `<ReactFlow>` (por volta da linha 413-417), troque:

```typescript
            defaultEdgeOptions={{
              animated: flow.enabled,
              style: { strokeWidth: 2, stroke: '#94a3b8' },
            }}
            connectionLineStyle={{ strokeWidth: 2, stroke: '#6366f1' }}
```

por:

```typescript
            defaultEdgeOptions={{
              type: 'default',
              style: { strokeWidth: 2, stroke: '#94a3b8' },
            }}
            connectionLineStyle={{ strokeWidth: 2, stroke: NODE_ACCENT.logic_if }}
```

(a animação de "executando" agora é só o anel no nó, entregue na Task 5/6; a linha `#6366f1` do connectionLineStyle vira `NODE_ACCENT.logic_if`, mesma cor visual, mas vinda do token.)

- [ ] **Step 4: Dark mode no container do canvas, `Controls`, `MiniMap` e hint de canvas vazio**

No JSX (por volta da linha 384), troque:

```typescript
        <div ref={reactFlowWrapper} className="flex-1 relative bg-slate-100">
```

por:

```typescript
        <div ref={reactFlowWrapper} className="flex-1 relative bg-slate-100 dark:bg-slate-950">
```

Troque:

```typescript
            <Controls className="!shadow-md !rounded-lg !border !border-slate-200" />
            <MiniMap
              className="!shadow-md !rounded-lg !border !border-slate-200"
```

por:

```typescript
            <Controls className="!shadow-md !rounded-lg !border !border-slate-200 dark:!border-slate-700 dark:!bg-slate-900" />
            <MiniMap
              className="!shadow-md !rounded-lg !border !border-slate-200 dark:!border-slate-700 dark:!bg-slate-900"
```

E o hint de canvas vazio (por volta da linha 442):

```typescript
                <div className="bg-white rounded-xl shadow-md border border-slate-200 px-6 py-5 text-center max-w-xs">
                  <p className="text-slate-400 text-2xl mb-2">⚡</p>
                  <p className="text-slate-600 font-semibold text-sm">
                    Arraste um gatilho para começar
                  </p>
                  <p className="text-slate-400 text-xs mt-1">
                    Use a paleta à esquerda para adicionar nodes
                  </p>
                </div>
```

por:

```typescript
                <div className="bg-white dark:bg-slate-900 rounded-xl shadow-md border border-slate-200 dark:border-slate-700 px-6 py-5 text-center max-w-xs">
                  <p className="text-slate-400 dark:text-slate-500 text-2xl mb-2">⚡</p>
                  <p className="text-slate-600 dark:text-slate-300 font-semibold text-sm">
                    Arraste um gatilho para começar
                  </p>
                  <p className="text-slate-400 dark:text-slate-500 text-xs mt-1">
                    Use a paleta à esquerda para adicionar nodes
                  </p>
                </div>
```

- [ ] **Step 5: Dark mode no painel direito (abas Configurar/Logs)**

No JSX (por volta da linha 457), troque:

```typescript
        <div className="w-72 shrink-0 flex flex-col border-l border-slate-200 bg-white overflow-hidden">
          {/* Abas */}
          <div className="flex border-b border-slate-200 shrink-0">
```

por:

```typescript
        <div className="w-72 shrink-0 flex flex-col border-l border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
          {/* Abas */}
          <div className="flex border-b border-slate-200 dark:border-slate-700 shrink-0">
```

E nos dois botões de aba (linhas ~460-482), cada um tem:

```typescript
              className={`flex-1 py-2 text-xs font-medium transition-colors ${
                rightPanel === 'config'
                  ? 'text-slate-800 border-b-2 border-slate-800 -mb-px'
                  : 'text-slate-400 hover:text-slate-600'
              }`}
```

Troque (nos dois botões, ajustando `'config'`/`'logs'` conforme já está em cada um) para incluir `dark:`:

```typescript
              className={`flex-1 py-2 text-xs font-medium transition-colors ${
                rightPanel === 'config'
                  ? 'text-slate-800 dark:text-slate-100 border-b-2 border-slate-800 dark:border-slate-100 -mb-px'
                  : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
```

- [ ] **Step 6: Rodar type-check, lint e build**

Run: `npx tsc --noEmit && npm run lint && npm run build`
Expected: PASS.

- [ ] **Step 7: Verificação visual manual em claro e escuro**

Run: `npm run dev`. Abra um fluxo com o app em tema claro, depois troque para tema escuro (toggle do app) sem recarregar a página.
Expected: fundo do canvas, controles, minimapa, painel direito e hint de canvas vazio acompanham o tema; edges permanecem estáticas quando o fluxo não está executando (sem tracejado animado).

- [ ] **Step 8: Commit**

```bash
git add src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): canvas com dark mode, edges bezier sem animacao permanente"
```

---

## Task 9: Persistir e restaurar o viewport (posição/zoom da câmera)

A coluna `viewport` já existe em `flow_automations` e no tipo `FlowAutomation`, mas hoje nunca é gravada nem lida — o canvas sempre reabre com `fitView`.

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (assinatura de `onSave`, uso de `onMoveEnd`, `onInit`)
- Modify: `src/pages/Automations.tsx:955-974` (`handleSaveFlow`)

**Interfaces:**
- Consumes: `Viewport` de `@xyflow/react` (já importado indiretamente via `ReactFlowInstance`).
- Produces: a prop `onSave` de `FlowEditor` passa a ter assinatura `(nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[], viewport: Viewport) => Promise<void>` — a Fase 1b e qualquer código futuro que chame `FlowEditor` precisa dessa 4ª posição.

- [ ] **Step 1: Adicionar estado de viewport e capturar mudanças em `FlowEditor.tsx`**

Em `src/components/features/flow-editor/FlowEditor.tsx`, adicione ao import do `@xyflow/react` (linha 1-14) o tipo `Viewport`:

```typescript
  Panel,
  type Viewport,
} from '@xyflow/react'
```

Adicione um ref para o viewport atual, logo após `const rfInstanceRef = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null)` (linha 77):

```typescript
  const viewportRef = useRef<Viewport>(flow.viewport ?? { x: 0, y: 0, zoom: 1 })
```

Troque o `onInit` (linha 147-150):

```typescript
  const onInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    rfInstanceRef.current = instance
    instance.fitView({ padding: 0.2 })
  }, [])
```

por (restaura o viewport salvo se existir; só faz `fitView` se não houver um salvo):

```typescript
  const onInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    rfInstanceRef.current = instance
    const saved = flow.viewport
    if (saved && (saved.x !== 0 || saved.y !== 0 || saved.zoom !== 1)) {
      instance.setViewport(saved)
    } else {
      instance.fitView({ padding: 0.2 })
    }
  }, [flow.viewport])
```

Adicione um handler `onMoveEnd` para manter `viewportRef` atualizado, logo após `onInit`:

```typescript
  const onMoveEnd = useCallback((_event: unknown, viewport: Viewport) => {
    viewportRef.current = viewport
  }, [])
```

Passe `onMoveEnd={onMoveEnd}` como prop do `<ReactFlow>` (junto das demais props, por volta da linha 398).

- [ ] **Step 2: Incluir o viewport no autosave e no `handleSave` manual**

No efeito de autosave (linhas 102-118), troque:

```typescript
      const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))
      onSaveRef.current(nodes, edges, triggerNodes.map(n => String(n.type))).catch(() => {
```

por:

```typescript
      const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))
      onSaveRef.current(nodes, edges, triggerNodes.map(n => String(n.type)), viewportRef.current).catch(() => {
```

Em `handleSave` (linhas 236-245), troque:

```typescript
  const handleSave = useCallback(async () => {
    const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))

    if (triggerNodes.length > 1) {
      toast.error('Cada fluxo permite apenas um gatilho. Remova os gatilhos extras antes de salvar.')
      return
    }

    await onSave(nodes, edges, triggerNodes.map(n => String(n.type)))
  }, [nodes, edges, onSave])
```

por:

```typescript
  const handleSave = useCallback(async () => {
    const triggerNodes = nodes.filter(n => String(n.type).startsWith('trigger_'))

    if (triggerNodes.length > 1) {
      toast.error('Cada fluxo permite apenas um gatilho. Remova os gatilhos extras antes de salvar.')
      return
    }

    await onSave(nodes, edges, triggerNodes.map(n => String(n.type)), viewportRef.current)
  }, [nodes, edges, onSave])
```

- [ ] **Step 3: Atualizar a prop `onSave` do tipo `Props` de `FlowEditor`**

Na definição de `Props` (linhas 63-69), troque:

```typescript
type Props = {
  flow: FlowAutomation
  onSave: (nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[]) => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onBack: () => void
  isSaving: boolean
}
```

por:

```typescript
type Props = {
  flow: FlowAutomation
  onSave: (nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[], viewport: Viewport) => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onBack: () => void
  isSaving: boolean
}
```

- [ ] **Step 4: Atualizar `handleSaveFlow` em `Automations.tsx` para gravar o viewport**

Em `src/pages/Automations.tsx`, troque a assinatura e o corpo de `handleSaveFlow` (linhas 955-974):

```typescript
  async function handleSaveFlow(nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[]) {
    if (!editingFlow) return
    setIsSavingFlow(true)
    try {
      const triggerType = triggerTypes[0] ?? null
      const triggerTypesValue = triggerTypes.length > 0 ? triggerTypes : null
      const { error } = await supabase
        .from('flow_automations')
        .update({ nodes, edges, trigger_type: triggerType, trigger_types: triggerTypesValue, updated_at: new Date().toISOString() } as never)
        .eq('id', editingFlow.id)
      if (error) throw error
      setEditingFlow(prev => prev ? { ...prev, nodes, edges, trigger_type: triggerType, trigger_types: triggerTypesValue } : null)
      qc.invalidateQueries({ queryKey: ['flow-automations', org?.id] })
      toast.success('Fluxo salvo!')
    } catch {
      toast.error('Erro ao salvar fluxo')
    } finally {
      setIsSavingFlow(false)
    }
  }
```

por:

```typescript
  async function handleSaveFlow(nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[], viewport: FlowAutomation['viewport']) {
    if (!editingFlow) return
    setIsSavingFlow(true)
    try {
      const triggerType = triggerTypes[0] ?? null
      const triggerTypesValue = triggerTypes.length > 0 ? triggerTypes : null
      const { error } = await supabase
        .from('flow_automations')
        .update({ nodes, edges, viewport, trigger_type: triggerType, trigger_types: triggerTypesValue, updated_at: new Date().toISOString() } as never)
        .eq('id', editingFlow.id)
      if (error) throw error
      setEditingFlow(prev => prev ? { ...prev, nodes, edges, viewport, trigger_type: triggerType, trigger_types: triggerTypesValue } : null)
      qc.invalidateQueries({ queryKey: ['flow-automations', org?.id] })
      toast.success('Fluxo salvo!')
    } catch {
      toast.error('Erro ao salvar fluxo')
    } finally {
      setIsSavingFlow(false)
    }
  }
```

- [ ] **Step 5: Rodar type-check, lint, build**

Run: `npx tsc --noEmit && npm run lint && npm run build`
Expected: PASS — o tipo de `onSave` casa nos dois lados (`FlowEditor` chama com 4 argumentos, `Automations.tsx` define `handleSaveFlow` com 4 parâmetros, e o JSX em `Automations.tsx:1073` `onSave={handleSaveFlow}` continua type-compatível pois a assinatura de função aceita o mesmo shape).

- [ ] **Step 6: Verificação manual de persistência**

Run: `npm run dev`. Abra um fluxo, arraste o canvas para uma posição bem diferente do centro e dê zoom, espere 2s (autosave) ou clique "Salvar", saia do editor (botão voltar) e reabra o mesmo fluxo.
Expected: o canvas reabre na mesma posição/zoom em que foi deixado, não mais sempre centralizado via `fitView`.

- [ ] **Step 7: Commit**

```bash
git add src/components/features/flow-editor/FlowEditor.tsx src/pages/Automations.tsx
git commit -m "feat(fluxos-plus): persistir e restaurar o viewport (posicao/zoom) do canvas"
```

---

## Task 10: Busca e dark mode na paleta lateral de nós

`FlowNodePalette.tsx` hoje é `bg-white border-slate-200` fixo e não tem busca — com 8 gatilhos + 7 ações + 3 lógicas + IA, listar tudo sem filtro já é bastante item para escanear visualmente.

**Files:**
- Modify: `src/components/features/flow-editor/FlowNodePalette.tsx` (arquivo inteiro, 137 linhas)

**Interfaces:**
- Consumes: `TRIGGER_NODES`, `LOGIC_NODES`, `ACTION_RESOURCES` de `./types` (sem mudança de shape).
- Produces: mesma assinatura pública (`FlowNodePalette()` sem props), comportamento novo é só busca client-side.

- [ ] **Step 1: Adicionar estado de busca e ícone de lupa**

Em `src/components/features/flow-editor/FlowNodePalette.tsx`, adicione o import de `useState`:

```typescript
import { useState } from 'react'
```

E adicione `MagnifyingGlass` à lista de ícones importados de `@phosphor-icons/react` (linha 1-6):

```typescript
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
  User, Envelope, Globe, WhatsappLogo,
  GitBranch, ArrowsSplit, Timer, Robot, Cpu,
  MagnifyingGlass,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Reescrever o componente `FlowNodePalette` com busca e dark mode**

Substitua a função `export function FlowNodePalette()` (linhas 71-136) inteira por:

```typescript
export function FlowNodePalette() {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()

  const triggers = TRIGGER_NODES.filter(n => !q || n.label.toLowerCase().includes(q))
  const actions = ACTION_RESOURCES.filter(r => !q || r.label.toLowerCase().includes(q))
  const logic = LOGIC_NODES.filter(n => !q || n.label.toLowerCase().includes(q))
  const showAiAgent = !q || 'agente de ia'.includes(q) || 'ia'.includes(q)
  const nothingFound = q.length > 0 && triggers.length === 0 && actions.length === 0 && logic.length === 0 && !showAiAgent

  return (
    <aside className="w-52 flex-shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-700 overflow-y-auto">
      <div className="p-3">
        <div className="relative mb-3">
          <MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Buscar node…"
            className="w-full pl-7 pr-2 py-1.5 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700
              bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200
              placeholder:text-slate-400 dark:placeholder:text-slate-500
              focus:outline-none focus:ring-2 focus:ring-blue-400/40"
          />
        </div>

        {nothingFound && (
          <p className="text-[11px] text-slate-400 dark:text-slate-500 text-center py-4">
            Nenhum node encontrado
          </p>
        )}

        {triggers.length > 0 && (
          <Section title="Gatilhos">
            {triggers.map(node => (
              <PaletteItem
                key={node.type}
                type={node.type}
                label={node.label}
                icon={node.icon}
                color={node.color}
                bgColor={node.bgColor}
                borderColor={node.borderColor}
              />
            ))}
          </Section>
        )}

        {actions.length > 0 && (
          <Section title="Ações">
            {actions.map(r => (
              <PaletteItem
                key={r.resource}
                type="action"
                resource={r.resource}
                label={r.label}
                icon={r.icon}
                color={r.color}
                bgColor={r.bgColor}
                borderColor={r.borderColor}
              />
            ))}
          </Section>
        )}

        {logic.length > 0 && (
          <Section title="Lógica">
            {logic.map(node => (
              <PaletteItem
                key={node.type}
                type={node.type}
                label={node.label}
                icon={node.icon}
                color={node.color}
                bgColor={node.bgColor}
                borderColor={node.borderColor}
              />
            ))}
          </Section>
        )}

        {showAiAgent && (
          <Section title="Agente de IA">
            <PaletteItem
              type="ai_agent"
              label="Agente de IA"
              description="Orquestrador"
              icon="Robot"
              color="text-violet-600"
              bgColor="bg-violet-50"
              borderColor="border-violet-200"
            />
          </Section>
        )}
      </div>
    </aside>
  )
}
```

- [ ] **Step 3: Aplicar dark mode em `Section` e `PaletteItem`**

Na função `Section` (linhas 58-69), troque `text-slate-400` por `text-slate-400 dark:text-slate-500` no `<p>` do título:

```typescript
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <p className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-1 mb-2">
        {title}
      </p>
      <div className="space-y-1.5">
        {children}
      </div>
    </div>
  )
}
```

Na função `PaletteItem`, as classes `bgColor`/`borderColor`/`color` já vêm parametrizadas de `types.ts` (ex.: `bg-amber-50 border-amber-300 text-amber-700`) e não têm variante dark — isso é aceitável nesta task porque a Fase 1b vai revisar as cores de `types.ts` junto com o redesign de cada nó; por ora, adicione só um fallback de contraste no wrapper para não ficar ilegível em dark mode. Troque a `className` do `<div draggable>` (linhas 43-51):

```typescript
      className={`
        flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-grab active:cursor-grabbing
        transition-all hover:shadow-sm select-none
        ${bgColor} ${borderColor}
      `}
```

por:

```typescript
      className={`
        flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-grab active:cursor-grabbing
        transition-all hover:shadow-sm hover:brightness-95 dark:hover:brightness-125 select-none
        dark:bg-opacity-90
        ${bgColor} ${borderColor}
      `}
```

- [ ] **Step 4: Rodar type-check e lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS.

- [ ] **Step 5: Verificação manual**

Run: `npm run dev`. Abra um fluxo, digite "http" no campo de busca da paleta.
Expected: só a seção "Ações" aparece, com apenas o item "HTTP"; limpar a busca faz todas as seções voltarem.

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/FlowNodePalette.tsx
git commit -m "feat(fluxos-plus): busca e dark mode na paleta lateral de nos"
```

---

## Task 11: Dark mode na toolbar do editor

`FlowEditorToolbar.tsx` é `bg-white border-slate-200` fixo, sem `dark:` variants.

**Files:**
- Modify: `src/components/features/flow-editor/FlowEditorToolbar.tsx` (arquivo inteiro, 91 linhas)

**Interfaces:**
- Consumes: nenhuma.
- Produces: mesma assinatura pública (`Props` inalterada).

- [ ] **Step 1: Aplicar `dark:` nas classes do container e dos textos**

Em `src/components/features/flow-editor/FlowEditorToolbar.tsx`, troque a `className` da `<div>` raiz (linha 28):

```typescript
    <div className="flex items-center gap-3 px-4 py-3 bg-white border-b border-slate-200 shadow-sm z-10">
```

por:

```typescript
    <div className="flex items-center gap-3 px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 shadow-sm z-10">
```

Troque o botão "Voltar" (linha 32):

```typescript
        className="flex items-center gap-1.5 text-slate-500 hover:text-slate-700 transition-colors text-sm font-medium"
```

por:

```typescript
        className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors text-sm font-medium"
```

Troque o separador (linha 38):

```typescript
      <span className="text-slate-300">|</span>
```

por:

```typescript
      <span className="text-slate-300 dark:text-slate-700">|</span>
```

Troque o nome do fluxo (linha 41-43):

```typescript
      <h1 className="text-slate-800 font-semibold text-sm flex-1 truncate">
        {flowName}
      </h1>
```

por:

```typescript
      <h1 className="text-slate-800 dark:text-slate-100 font-semibold text-sm flex-1 truncate">
        {flowName}
      </h1>
```

Troque o badge de status ativo/inativo (linhas 46-51):

```typescript
      <div className={`flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full
        ${enabled ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'}`}
      >
```

por:

```typescript
      <div className={`flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full
        ${enabled ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}
      >
```

Os botões "Ativar/Desativar", "Executar" e "Salvar" (linhas 54-88) já usam cores saturadas (`bg-red-... /bg-green-.../bg-violet-600/bg-blue-600`) com texto branco fixo, que mantêm bom contraste em ambos os temas — não precisam de `dark:` variant.

- [ ] **Step 2: Rodar type-check e lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS.

- [ ] **Step 3: Verificação manual**

Run: `npm run dev`. Abra um fluxo com o app em dark mode.
Expected: a toolbar (fundo, nome do fluxo, separador, badge de status) acompanha o tema escuro; os botões de ação continuam legíveis.

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/FlowEditorToolbar.tsx
git commit -m "feat(fluxos-plus): dark mode na toolbar do editor de fluxos"
```

---

## Verificação final da Fase 1a

- [ ] **Step 1: Suíte completa**

Run: `npx tsc --noEmit && npm run lint && npm run test && npm run build`
Expected: PASS em tudo — nenhuma regressão nas 11 tasks.

- [ ] **Step 2: Fumaça manual completa**

Run: `npm run dev`. Percorra: criar um fluxo novo → arrastar um trigger, uma ação, um IF → conectar → mover o canvas e dar zoom → salvar → sair → reabrir (viewport restaurado) → alternar dark/light (tudo acompanha) → buscar na paleta → abrir seletor de sub-nó do Agente de IA (sem itens "Em breve") → tentar configurar "Qualificar com IA" (não existe mais no dropdown de Lead) → executar manualmente (badge de status no canto inferior direito, nó em execução com anel girando, edges não ficam tracejadas fora da execução).

Após essa verificação, a Fase 1a está pronta para a Fase 1b (redesenho visual de cada tipo de nó individual sobre esta fundação).
