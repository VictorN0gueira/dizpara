# Fluxos Plus — Fase 4 (Testar nó individual) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Usuário pode clicar "Testar nó" num nó do fluxo, escolher um lead real, e ver exatamente o que aquele nó faria com aquele lead — sem disparar o fluxo inteiro e sem enviar WhatsApp/email/mutar dados de verdade (exceto HTTP e chamada de IA, que executam de verdade porque são a única forma de validar a integração).

**Architecture:** Backend: novo modo `test_node` no handler HTTP do `flow-processor`, reaproveitando os mesmos padrões de auth/validação cross-org já existentes; carrega o último run bem-sucedido do fluxo pra dar contexto de tokens `{no:alias.campo}` de nós a montante; executa só o nó pedido através das MESMAS funções já existentes (`executeActionNode`, `executeAiAgentNode`, `evaluateIfNode`, `evaluateSwitchNode`), passando um array de log isolado (não grava em `flow_automation_runs`); `executeActionNode` ganha um novo parâmetro `dryRun` que pula os efeitos externos reais de WhatsApp/Email/mutações de lead-tag-group-campanha, mas não afeta o branch HTTP. Frontend: um modal novo (`TestNodeModal.tsx`) que reaproveita o padrão de busca de lead já usado em `FlowManualRunModal.tsx` e reaproveita `FlowNodeIOPanel.tsx` (sem alterações) pra mostrar o resultado.

**Tech Stack:** Deno (Edge Function `supabase/functions/flow-processor`), React + TypeScript + Vitest (`src/components/features/flow-editor`).

## Global Constraints

- `test_node` NUNCA grava em `flow_automation_runs` — o teste é sempre efêmero, resposta HTTP direta.
- Efeitos externos reais (WhatsApp, Email, mutações de lead/tag/grupo/campanha) são SEMPRE simulados em `test_node` — nunca enviam mensagem real nem mutam dados reais.
- HTTP e chamada ao provedor de IA (nó `ai_agent`) SEMPRE executam de verdade em `test_node` — são a única forma de confirmar que a integração está correta.
- Auth idêntica ao resto do `flow-processor`: JWT via `Authorization: Bearer`, `org_id` derivado de `profiles` a partir do usuário autenticado — nunca confiado no payload. `flow_id` e `lead_id` devem pertencer ao mesmo `org_id`.
- Deploy do `flow-processor` é manual via SSH (self-hosted, sem CLI/pipeline) — a última tarefa é um roteiro guiado, não automatizado, com cada comando de produção confirmado antes de rodar.
- `npm run build` (`tsc -b && vite build`) é a checagem de tipo autoritativa do frontend.
- Nenhum tipo de nó novo é adicionado.

---

### Task 1: Backend — parâmetro `dryRun` em `executeActionNode`

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts:606-700` (assinatura de `executeActionNode` + branches `lead`/`tag`/`group`/`campaign`/`whatsapp`/`email`)
- Create: `supabase/functions/flow-processor/actionDryRun.ts`
- Create: `supabase/functions/flow-processor/actionDryRun.test.ts`

**Interfaces:**
- Produces: `executeActionNode(supabase, node, nodes, lead, orgId, flowId, nodesLog, nodeStart, dryRun = false)` — novo 9º parâmetro opcional, default `false` preserva o comportamento atual (o único call site existente, em `traverseGraph`, não precisa mudar). Task 2 chama esta função com `dryRun = true`.
- Consumes: nada de tarefas anteriores.

- [ ] **Step 1: Ler o estado atual exato antes de editar**

Leia `supabase/functions/flow-processor/index.ts` nas linhas 606-700 (assinatura de `executeActionNode` até o fim do branch `email`) e confirme que bate com o texto abaixo antes de aplicar as mudanças — os números de linha podem ter deslocado 1-2 linhas desde que este plano foi escrito; se divergir, localize os mesmos trechos por conteúdo (`async function executeActionNode`, `if (resource === 'lead')`, `await transporter.sendMail`).

- [ ] **Step 2: Escrever o teste de comportamento (RED)**

Este projeto testa a Edge Function via Deno test (não Vitest — runtime separado, confirmado na Fase 3). Como `executeActionNode` depende de um client Supabase real (`ReturnType<typeof createClient>`), testar via chamada direta exigiria mocks pesados do Supabase — em vez disso, este teste valida a lógica de decisão de dry-run de forma isolada, extraindo o comportamento de guarda para uma função pura testável.

Crie `supabase/functions/flow-processor/actionDryRun.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { shouldSkipRealEffect } from './actionDryRun.ts'

Deno.test('shouldSkipRealEffect - dryRun=true pula lead/tag/group/campaign/whatsapp/email', () => {
  assertEquals(shouldSkipRealEffect('lead', false), true)
  assertEquals(shouldSkipRealEffect('tag', false), true)
  assertEquals(shouldSkipRealEffect('group', false), true)
  assertEquals(shouldSkipRealEffect('campaign', false), true)
  assertEquals(shouldSkipRealEffect('whatsapp', false), true)
  assertEquals(shouldSkipRealEffect('email', false), true)
})

Deno.test('shouldSkipRealEffect - dryRun=true NUNCA pula http', () => {
  assertEquals(shouldSkipRealEffect('http', false), false)
})

Deno.test('shouldSkipRealEffect - dryRun=false (execução real) nunca pula nada', () => {
  assertEquals(shouldSkipRealEffect('lead', true), false)
  assertEquals(shouldSkipRealEffect('whatsapp', true), false)
  assertEquals(shouldSkipRealEffect('http', true), false)
})
```

Nota: o parâmetro chama-se `dryRun` na assinatura de `executeActionNode`, mas a função pura `shouldSkipRealEffect(resource, isRealExecution)` inverte a semântica pra deixar a lógica de guarda mais legível — `isRealExecution = !dryRun`. Use exatamente essa assinatura no Step 4.

- [ ] **Step 3: Rodar e confirmar falha**

Run: `deno test --allow-none supabase/functions/flow-processor/actionDryRun.test.ts`
Expected: FAIL — módulo `actionDryRun.ts` não existe.

- [ ] **Step 4: Criar `actionDryRun.ts`**

Crie `supabase/functions/flow-processor/actionDryRun.ts`:

```ts
const REAL_EFFECT_RESOURCES = new Set(['lead', 'tag', 'group', 'campaign', 'whatsapp', 'email'])

// resource === 'http' sempre executa de verdade (única forma de validar a integração);
// os demais recursos com efeito externo real são pulados quando isRealExecution é false.
export function shouldSkipRealEffect(resource: string, isRealExecution: boolean): boolean {
  if (isRealExecution) return false
  return REAL_EFFECT_RESOURCES.has(resource)
}
```

- [ ] **Step 5: Rodar e confirmar sucesso**

Run: `deno test --allow-none supabase/functions/flow-processor/actionDryRun.test.ts`
Expected: `ok | 3 passed | 0 failed`

- [ ] **Step 6: Adicionar `dryRun` à assinatura de `executeActionNode` e importar o helper**

No topo de `index.ts`, junto aos outros imports:

```ts
import { shouldSkipRealEffect } from './actionDryRun.ts'
```

Altere a assinatura (linhas 606-616):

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
  dryRun = false,
) {
```

- [ ] **Step 7: Guardar os 4 branches de mutação (lead/tag/group/campaign)**

Troque:

```ts
    if (resource === 'lead') {
      await executeLeadOperation(supabase, lead, operation, payload)
    } else if (resource === 'tag') {
      await executeTagOperation(supabase, lead, operation, payload, orgId)
    } else if (resource === 'group') {
      await executeGroupOperation(supabase, lead, operation, payload)
    } else if (resource === 'campaign') {
      await executeCampaignOperation(supabase, lead, operation, payload, orgId)
```

por:

```ts
    if (resource === 'lead') {
      if (!shouldSkipRealEffect(resource, !dryRun)) await executeLeadOperation(supabase, lead, operation, payload)
    } else if (resource === 'tag') {
      if (!shouldSkipRealEffect(resource, !dryRun)) await executeTagOperation(supabase, lead, operation, payload, orgId)
    } else if (resource === 'group') {
      if (!shouldSkipRealEffect(resource, !dryRun)) await executeGroupOperation(supabase, lead, operation, payload)
    } else if (resource === 'campaign') {
      if (!shouldSkipRealEffect(resource, !dryRun)) await executeCampaignOperation(supabase, lead, operation, payload, orgId)
```

- [ ] **Step 8: Guardar o envio real de WhatsApp**

Dentro do branch `whatsapp`, a chamada real é:

```ts
        await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
          body: JSON.stringify({ number: phone, textMessage: { text: message } }),
        })
```

Troque por:

```ts
        if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
          await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
            body: JSON.stringify({ number: phone, textMessage: { text: message } }),
          })
        }
```

- [ ] **Step 9: Guardar o envio real de Email**

Localize (via grep, o texto exato não muda) `await transporter.sendMail({` em `index.ts` (linhas 692-697 no momento em que este plano foi escrito):

```ts
      await transporter.sendMail({
        from: `${config.from_name} <${config.from_email}>`,
        to: lead.email,
        subject,
        html,
      })

      nodesLog.push({ node_id: node.id, type: 'action', status: 'success', duration_ms: Date.now() - nodeStart, input: sanitizeIO({ ...contextSnapshot, interpolated_subject: subject, interpolated_message: html }), output: { resource, operation, to: lead.email } })
      return
```

Troque por:

```ts
      if (!shouldSkipRealEffect('email', !dryRun)) {
        await transporter.sendMail({
          from: `${config.from_name} <${config.from_email}>`,
          to: lead.email,
          subject,
          html,
        })
      }

      nodesLog.push({
        node_id: node.id, type: 'action', status: 'success', duration_ms: Date.now() - nodeStart,
        input: sanitizeIO({ ...contextSnapshot, interpolated_subject: subject, interpolated_message: html }),
        output: { resource, operation, to: lead.email, ...(dryRun ? { simulated: true } : {}) },
      })
      return
```

- [ ] **Step 10: Marcar `simulated` no push genérico (lead/tag/group/campaign/whatsapp)**

Esses 5 recursos não têm push próprio — caem no push genérico no fim de `executeActionNode` (após o fechamento do `if/else if` de recursos, antes do `catch`):

```ts
    nodesLog.push({ node_id: node.id, type: 'action', status: 'success', duration_ms: Date.now() - nodeStart, input: sanitizeIO(nodeInput), output: { resource, operation } })
```

Troque por:

```ts
    nodesLog.push({
      node_id: node.id, type: 'action', status: 'success', duration_ms: Date.now() - nodeStart,
      input: sanitizeIO(nodeInput),
      output: { resource, operation, ...(dryRun && resource !== 'http' ? { simulated: true } : {}) },
    })
```

(A condição `resource !== 'http'` é defensiva — o branch `http` sempre tem seu próprio `return` antes de chegar aqui, então nunca cai neste push; mantida só por clareza caso a estrutura do arquivo mude no futuro.)

- [ ] **Step 11: Rodar os testes e verificar tipos**

Run: `deno test --allow-none supabase/functions/flow-processor/actionDryRun.test.ts`
Expected: `ok | 3 passed | 0 failed`

Run: `deno check supabase/functions/flow-processor/index.ts`
Expected: mesma quantidade de erros pré-existentes de antes desta mudança (confirme rodando `git stash && deno check supabase/functions/flow-processor/index.ts | grep -c error && git stash pop` e comparando a contagem antes/depois — deve ser igual, nenhum erro novo introduzido).

- [ ] **Step 12: Commit**

```bash
git add supabase/functions/flow-processor/actionDryRun.ts supabase/functions/flow-processor/actionDryRun.test.ts supabase/functions/flow-processor/index.ts
git commit -m "feat(flow-processor): parametro dryRun em executeActionNode para simular efeitos externos"
```

---

### Task 2: Backend — modo `test_node` no handler principal

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts:179-296` (destructuring do body + novo bloco de modo, inserido logo após o bloco `resume_run_id`)

**Interfaces:**
- Consumes: `executeActionNode(..., dryRun)` da Task 1; `resolveTokens`, `NodeLog` (Fase 3); `evaluateIfNode(node, lead): boolean` e `evaluateSwitchNode(node, lead): string` (já existentes, linhas 1235/1262); `executeAiAgentNode(supabase, node, nodes, edges, lead, orgId, flowId, nodesLog, nodeStart)` (já existente, sem mudanças).
- Produces: resposta HTTP `{ input, output, error, simulated }` do modo `test_node` — consumida pela Task 3 (frontend).

- [ ] **Step 1: Adicionar `test_node`/`node_id` ao destructuring do body**

Em `index.ts`, dentro do bloco de destructuring do body (linhas 181-201), adicione os 2 campos novos ao objeto e ao type annotation:

```ts
    const {
      flow_id,
      trigger_type,
      lead_id,
      org_id,
      triggered_by = 'system',
      batch = false,
      event_data = {},
      resume_pending = false,
      resume_run_id,
      test_node = false,
      node_id,
    } = body as {
      flow_id?: string
      trigger_type?: string
      lead_id?: string
      org_id?: string
      triggered_by?: string
      batch?: boolean
      event_data?: Record<string, unknown>
      resume_pending?: boolean
      resume_run_id?: string
      test_node?: boolean
      node_id?: string
    }
```

- [ ] **Step 2: Inserir o bloco do modo `test_node`**

Logo depois do bloco `if (resume_run_id) { ... }` (que termina, no momento em que este plano foi escrito, na linha 289 com `}`) e ANTES de `if (!org_id && !flow_id) { ... }`, insira:

```ts
    // Modo teste de nó individual — nunca grava em flow_automation_runs.
    if (test_node) {
      if (!isUserAuth) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }
      if (!flow_id || !node_id || !lead_id) {
        return new Response(JSON.stringify({ error: 'flow_id, node_id e lead_id são obrigatórios' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }

      let testFlowQuery = supabase.from('flow_automations').select('*').eq('id', flow_id)
      if (trustedOrgId) testFlowQuery = testFlowQuery.eq('org_id', trustedOrgId)
      const { data: testFlow } = await testFlowQuery.single()
      if (!testFlow) {
        return new Response(JSON.stringify({ error: 'Flow not found' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }

      const { data: testLead } = await supabase
        .from('leads')
        .select(LEAD_SELECT)
        .eq('id', lead_id)
        .eq('org_id', testFlow.org_id)
        .single()
      if (!testLead) {
        return new Response(JSON.stringify({ error: 'Lead not found' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }

      const testNodes = (testFlow.nodes ?? []) as FlowNode[]
      const testEdges = (testFlow.edges ?? []) as FlowEdge[]
      const targetNode = testNodes.find(n => n.id === node_id)
      if (!targetNode) {
        return new Response(JSON.stringify({ error: 'Node not found neste flow' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }

      // Contexto de tokens {no:alias.campo} para nós a montante: reaproveita o último
      // run bem-sucedido do fluxo, se existir. Sem run ainda: array vazio, tokens {no:...}
      // referenciando nós a montante ficam literais no resultado (mesmo comportamento
      // de resolveTokens para alias sem log disponível, já coberto na Fase 3).
      const { data: lastRun } = await supabase
        .from('flow_automation_runs')
        .select('nodes_log')
        .eq('flow_id', flow_id)
        .eq('status', 'success')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      const testNodesLog: NodeLog[] = lastRun?.nodes_log ? [...(lastRun.nodes_log as NodeLog[])] : []
      const captureFrom = testNodesLog.length
      const testNodeStart = Date.now()

      try {
        const nodeType = String(targetNode.type)
        if (nodeType === 'action') {
          await executeActionNode(supabase, targetNode, testNodes, testLead, testFlow.org_id, flow_id, testNodesLog, testNodeStart, true)
        } else if (nodeType === 'ai_agent') {
          await executeAiAgentNode(supabase, targetNode, testNodes, testEdges, testLead, testFlow.org_id, flow_id, testNodesLog, testNodeStart)
        } else if (nodeType === 'logic_if') {
          const field = String(targetNode.data.field ?? '')
          const branch = evaluateIfNode(targetNode, testLead) ? 'yes' : 'no'
          testNodesLog.push({
            node_id: targetNode.id, type: nodeType, status: 'success', duration_ms: Date.now() - testNodeStart,
            input: { evaluated_field: field, field_value: getLeadFieldValue(testLead, field), operator: String(targetNode.data.operator ?? ''), compare_value: targetNode.data.value },
            output: { branch },
          })
        } else if (nodeType === 'logic_switch') {
          const field = String(targetNode.data.field ?? '')
          const branch = evaluateSwitchNode(targetNode, testLead)
          testNodesLog.push({
            node_id: targetNode.id, type: nodeType, status: 'success', duration_ms: Date.now() - testNodeStart,
            input: { evaluated_field: field, field_value: getLeadFieldValue(testLead, field) },
            output: { branch },
          })
        } else if (nodeType === 'logic_delay') {
          const amount = Number(targetNode.data.amount ?? 1)
          const unit = String(targetNode.data.unit ?? 'hour')
          testNodesLog.push({
            node_id: targetNode.id, type: nodeType, status: 'success', duration_ms: Date.now() - testNodeStart,
            input: { delay_amount: amount, delay_unit: unit },
            output: { simulated: true },
          })
        } else {
          return new Response(JSON.stringify({ error: `Nó do tipo "${nodeType}" não é testável individualmente` }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        testNodesLog.push({ node_id: targetNode.id, type: String(targetNode.type), status: 'error', duration_ms: Date.now() - testNodeStart, error: msg })
      }

      const resultEntry = testNodesLog[captureFrom]
      const simulated = typeof resultEntry?.output === 'object' && resultEntry.output !== null && 'simulated' in resultEntry.output
        ? Boolean((resultEntry.output as Record<string, unknown>).simulated)
        : false

      return new Response(JSON.stringify({
        input: resultEntry?.input ?? null,
        output: resultEntry?.output ?? null,
        error: resultEntry?.error ?? null,
        simulated,
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

```

Nota sobre `captureFrom`: como `testNodesLog` é semeado com o `nodes_log` do último run (que pode já ter uma entrada antiga para o MESMO `node_id`), a nova entrada é sempre a última a ser empilhada (`.push`) durante a execução acima — `testNodesLog[captureFrom]` (o índice logo após o array semeado) é sempre essa entrada nova, nunca uma antiga duplicada por `node_id`.

- [ ] **Step 3: Verificar tipos**

Run: `deno check supabase/functions/flow-processor/index.ts`
Expected: mesma contagem de erros pré-existentes de antes (nenhum erro novo — repita a comparação via `git stash` do Step 11 da Task 1 se necessário).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "feat(flow-processor): modo test_node para testar um no individual sem gravar run"
```

---

### Task 3: Frontend — botão "Testar nó" + modal de teste

**Files:**
- Create: `src/components/features/flow-editor/TestNodeModal.tsx`
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx` (header, linhas 379-398 no momento em que este plano foi escrito — confirme lendo antes de editar, pode ter deslocado)

**Interfaces:**
- Consumes: `FlowNodeIOPanel` (`src/components/features/flow-editor/FlowNodeIOPanel.tsx`, já existente, prop única `node: FlowNodeLog`, **sem alterações**); tipo `FlowNodeLog` de `./types` (já existente).
- Produces: nenhuma interface nova consumida por outra tarefa — este é o último componente da cadeia.

- [ ] **Step 1: Criar `TestNodeModal.tsx`**

Este componente reaproveita o padrão de busca de lead já usado em `FlowManualRunModal.tsx` (debounce de 300ms, busca em `leads` por `name`/`email`/`phone`, escopado por `org_id`) e o `FlowNodeIOPanel` (sem alterações) pra mostrar o resultado.

Crie `src/components/features/flow-editor/TestNodeModal.tsx`:

```tsx
import { useState, useEffect, useRef } from 'react'
import { X, MagnifyingGlass, Play } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { FlowNodeIOPanel } from './FlowNodeIOPanel'
import type { FlowNodeLog } from './types'

type Lead = { id: string; name: string; email: string | null; phone: string | null }

type Props = {
  flowId: string
  nodeId: string
  orgId: string
  onClose: () => void
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

export function TestNodeModal({ flowId, nodeId, orgId, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Lead[]>([])
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null)
  const [isTesting, setIsTesting] = useState(false)
  const [result, setResult] = useState<{ node: FlowNodeLog; simulated: boolean } | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([])
      return
    }
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(async () => {
      const escaped = query.trim().replace(/[%_\\]/g, '\\$&')
      const q = `%${escaped}%`
      const { data, error } = await supabase
        .from('leads')
        .select('id, name, email, phone')
        .or(`name.ilike.${q},email.ilike.${q},phone.ilike.${q}`)
        .eq('org_id', orgId)
        .limit(8)
      if (!error && data) setResults(data as Lead[])
    }, 300)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [query, orgId])

  async function handleTest() {
    if (!selectedLead) return
    setIsTesting(true)
    setResult(null)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      const res = await fetch(`${SUPABASE_URL}/functions/v1/flow-processor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          test_node: true,
          flow_id: flowId,
          node_id: nodeId,
          lead_id: selectedLead.id,
        }),
      })

      const json = await res.json()
      if (!res.ok) {
        toast.error(json.error ?? 'Erro ao testar nó')
        return
      }

      setResult({
        node: { node_id: nodeId, type: '', status: json.error ? 'error' : 'success', duration_ms: 0, input: json.input, output: json.output, error: json.error ?? undefined },
        simulated: Boolean(json.simulated),
      })
    } catch {
      toast.error('Erro de conexão ao testar o nó')
    } finally {
      setIsTesting(false)
    }
  }

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-[480px] max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-800">Testar nó</h3>
          <button
            className="w-7 h-7 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3">
          {!selectedLead ? (
            <>
              <div className="relative">
                <MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  autoFocus
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar lead por nome, email ou telefone…"
                  className="w-full pl-7 pr-2 py-1.5 text-[12px] rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-400/40"
                />
              </div>
              <div className="flex flex-col gap-1 max-h-[240px] overflow-y-auto">
                {results.map((lead) => (
                  <button
                    key={lead.id}
                    className="text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-50 border border-transparent hover:border-slate-200"
                    onClick={() => setSelectedLead(lead)}
                  >
                    <p className="text-[12px] font-medium text-slate-800">{lead.name}</p>
                    <p className="text-[10px] text-slate-400">{lead.email ?? lead.phone ?? '—'}</p>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200">
                <div>
                  <p className="text-[12px] font-medium text-slate-800">{selectedLead.name}</p>
                  <p className="text-[10px] text-slate-400">{selectedLead.email ?? selectedLead.phone ?? '—'}</p>
                </div>
                <button
                  className="text-[10px] text-blue-600 hover:underline"
                  onClick={() => { setSelectedLead(null); setResult(null) }}
                >
                  Trocar
                </button>
              </div>

              <button
                type="button"
                disabled={isTesting}
                onClick={handleTest}
                className="flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-[12px] font-medium"
              >
                <Play size={13} weight="fill" />
                {isTesting ? 'Testando…' : 'Executar teste'}
              </button>

              {result && (
                <div className="flex flex-col gap-2">
                  <span
                    className={`self-start text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                      result.simulated ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'
                    }`}
                  >
                    {result.simulated ? 'Simulado' : 'Executado de verdade'}
                  </span>
                  <FlowNodeIOPanel node={result.node} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Confirmar shape de `FlowNodeLog` compatível**

Antes de prosseguir, leia `src/components/features/flow-editor/types.ts` e localize o tipo `FlowNodeLog` (procure por `type FlowNodeLog` ou `interface FlowNodeLog`). Confirme que os campos `node_id: string`, `type: string`, `status: 'success' | 'error' | 'skipped'`, `duration_ms: number`, `input?: unknown`, `output?: unknown`, `error?: string` batem com o objeto construído em `handleTest` acima (Step 1). Se `FlowNodeLog` exigir campos adicionais obrigatórios não cobertos, ajuste o objeto construído em `handleTest` para incluí-los com valores default sensatos (ex.: `duration_ms: 0`) — não altere `FlowNodeLog` em si.

- [ ] **Step 3: Adicionar o botão "Testar nó" no header de `FlowConfigPanel.tsx`**

Leia `FlowConfigPanel.tsx` antes de editar — localize o bloco do Header (procure por `{/* Header */}`, deve estar perto de onde o campo de alias foi adicionado na Fase 3). Importe o novo modal e adicione estado + botão:

```ts
import { TestNodeModal } from './TestNodeModal'
```

Dentro do componente `FlowConfigPanel`, logo após a linha `const { id, type, data } = selectedNode`, adicione:

```ts
  const [showTestModal, setShowTestModal] = useState(false)
  const TESTABLE_TYPES = new Set(['action', 'ai_agent', 'logic_if', 'logic_switch', 'logic_delay'])
```

No bloco do Header, logo após o `<div>` do campo de alias (fecha com `)}` antes do `</div>` final do header), adicione:

```tsx
        {TESTABLE_TYPES.has(String(type)) && flowId && orgId && (
          <button
            type="button"
            onClick={() => setShowTestModal(true)}
            className="mt-2 text-[11px] font-medium text-blue-600 hover:text-blue-700 hover:underline"
          >
            Testar nó
          </button>
        )}
```

E, logo antes do fechamento do componente (após a última `</div>` do JSX principal, antes do `)` final do `return`), adicione a renderização condicional do modal:

```tsx
      {showTestModal && flowId && orgId && (
        <TestNodeModal
          flowId={flowId}
          nodeId={id}
          orgId={orgId}
          onClose={() => setShowTestModal(false)}
        />
      )}
```

Confirme que `useState` já está importado no topo do arquivo (deve estar, é usado em outros lugares do componente) — caso não esteja, adicione ao import existente de `'react'`.

- [ ] **Step 4: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (139/139 testes reais, 1 suíte pré-existente e não relacionada falhando por ser Deno-only — mesma situação já confirmada nas tarefas da Fase 3).

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/TestNodeModal.tsx src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(fluxos-plus): botao Testar no com selecao de lead e resultado simulado/executado"
```

---

### Task 4: Deploy manual guiado do `flow-processor`

**Files:** nenhum (tarefa operacional).

**Interfaces:** Consome o resultado das Tarefas 1-3 já commitadas em `main`.

Executado pelo controller (humano + IA), não por subagente — envolve credenciais e uma Edge Function em produção. Cada comando confirmado antes de rodar.

- [ ] **Step 1: Backup do estado atual**

Antes de sobrescrever, salvar uma cópia local do `index.ts` atualmente em produção (mesmo padrão já usado no deploy da Fase 3: puxar o arquivo do servidor via SFTP/SSH antes de sobrescrever, salvar num caminho temporário fora do repositório).

- [ ] **Step 2: Deploy dos arquivos atualizados**

Copiar `supabase/functions/flow-processor/index.ts`, `tokens.ts` (inalterado desde a Fase 3) e os 2 arquivos novos desta fase (`actionDryRun.ts`) para o caminho real da função no servidor (`/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/flow-processor/`), depois reiniciar apenas o container `functions` com o comando dos 3 arquivos compose (`-p dizpara_supabase` obrigatório) — mesmo procedimento já validado no deploy da Fase 3.

- [ ] **Step 3: Confirmar saúde**

Checar `docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"` (esperado: `running`), grep nos logs recentes por `flow-processor`/erros de import relacionados a `actionDryRun.ts` (esperado: nenhum), e um smoke test via HTTPS público sem JWT válido (esperado: `401 Unauthorized` estruturado, prova de que o módulo bootou sem crash) — mesma sequência de verificação usada no deploy da Fase 3.

- [ ] **Step 4: Smoke test funcional do modo `test_node`**

Com um usuário autenticado real (ou pedindo ao usuário humano para fazer isso pela UI): abrir um fluxo existente, clicar "Testar nó" num nó de ação (ex. WhatsApp), escolher um lead real, executar o teste, e confirmar que a resposta mostra "Simulado" e NÃO chega a enviar mensagem real (checar que o lead não recebeu WhatsApp de verdade). Repetir para um nó HTTP e confirmar que "Executado de verdade" aparece (a chamada HTTP real acontece).

- [ ] **Step 5: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão da Fase 4 e do projeto Fluxos Plus como um todo (todas as 4 fases do spec original completas).
