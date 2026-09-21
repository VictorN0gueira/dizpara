# Bloco C — Templates + Janela de 24h Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao canal oficial da Meta a capacidade de enviar templates aprovados (parâmetros nomeados e posicionais) e de respeitar a janela de 24h da API oficial (texto livre só dentro da janela; template vale sempre) — hoje nenhuma das duas coisas existe.

**Architecture:** Trabalho 100% backend, sem UI nova (a tela de gerenciar templates é o Bloco F, que consome esta infraestrutura depois). Três módulos puros novos em `_shared/whatsapp/` (mapeamento de parâmetros, checagem de janela, extensão do `metaGraphDelete`), uma extensão em `sendViaMetaOfficial` (`_shared/whatsapp/provider.ts`) pra suportar `type: 'template'`, uma Edge Function nova (`manage-whatsapp-templates`) pro CRUD + sincronização com a Graph API da Meta, e o enforcement da janela de 24h entrando em `send-whatsapp/index.ts` nos 2 pontos que já chamam `sendViaMetaOfficial` (multi-instância e legado, criados no Bloco B).

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), TypeScript, PostgreSQL (migration nova), Meta Graph API (`message_templates` endpoint).

---

## Antes de começar (pesquisa já feita nesta sessão, não redescobrir)

**Decisão de escopo explícita — sem UI, sem vínculo campanha↔template ainda.** O plano macro (`~/.claude/plans/eventual-toasting-diffie.md`, seção Bloco C) fala só em "Edge Function nova de CRUD + submissão" — a tela de templates é `F.1`. Este plano NÃO adiciona coluna `template_id`/`whatsapp_template_id` em `campaigns`/`campaign_steps` — isso é decisão de UI (como o usuário escolhe um template pra uma campanha) e fica pro Bloco F. O que este plano entrega é a CAPACIDADE (schema, backend, envio) já pronta e testável por chamada direta, sem consumidor de UI ainda — mesmo padrão que o Bloco A entregou o webhook funcional antes de qualquer tela nova.

**Interpolação de variáveis — 3 implementações paralelas, nenhuma reusada diretamente.** Pesquisa confirmou (leitura completa dos 3 arquivos):
- `supabase/functions/_shared/message-vars.ts` — `MessageVarsLead { name, email?, phone?, city?, category? }`, função `interpolateVars(raw, lead, isGroup, now)` que faz uma cadeia de `.replace(/\{nome\}/g, ...)` por variável fixa (`{nome} {email} {telefone} {cidade} {empresa} {data} {hora}`). Usada em `send-whatsapp/index.ts` (linhas 1453-1464 modo multi, 2393-2404 modo legado) e em `_shared/interactive-interpolate.ts`.
- `trigger-processor/index.ts:2018-2039` — função LOCAL, mesmo nome `interpolateVars`, mas regex genérica `/\{(\w+)\}/gi` + tabela de lookup, com 3 variáveis A MAIS (`status`, `score`, `tags`).
- `send-email/index.ts:668-685` — outra implementação local, closures `applyVars`/`applyVarsHtml`.

Este plano usa `_shared/message-vars.ts` como fonte (é o vocabulário que `send-whatsapp/index.ts` — onde o envio de campanha WhatsApp realmente acontece — já usa), reexportando `interpolateVars` em vez de duplicar a lógica de substituição.

**`_shared/whatsapp/meta.ts` hoje** (arquivo completo lido, 117 linhas): tem `metaGraphPost(path, accessToken, body)`, `metaGraphGet(path, accessToken)` (SEM suporte a paginação estruturada — quem chama constrói a query string manualmente no `path`), `fetchBinaryWithBearer(url, accessToken, maxBytes)`. `GRAPH_BASE = https://graph.facebook.com/${META_GRAPH_VERSION}` (`v21.0` default), `FETCH_TIMEOUT_MS = 15_000`. **`metaGraphDelete` NÃO EXISTE** (confirmado por grep) — a Graph API deleta template por NOME, não por ID.

**`_shared/whatsapp/provider.ts` hoje** (arquivo completo lido, 96 linhas):
```typescript
export interface MetaSendParams {
  instanceId: string
  phoneNumberId: string
  to: string
  text?: string
  mediaUrl?: string
  mediaType?: 'image' | 'video' | 'document' | 'audio'
}
export interface MetaSendResult { ok: boolean; status: number; rawError?: string; waMessageId?: string }
export async function sendViaMetaOfficial(supabase: any, params: MetaSendParams): Promise<MetaSendResult>
```
Branch de decisão hoje é binário (mídia OU texto, nunca template) — confirmado por leitura completa, zero menção a `template`/`components`/`interactive` no arquivo.

**`whatsapp_templates` já existe** (migration 516, colunas: `id, org_id, instance_id, meta_template_id, name, language, category, status, rejection_reason, components jsonb, variable_map jsonb, created_at, synced_at`). Falta `parameter_format`. Índices já existentes: único em `(instance_id, name, language)`, único parcial em `meta_template_id`. RLS já protege contra o gap de segurança da migration 201 (instance_id de outra org).

**Janela de 24h — nada existe hoje.** Nenhum índice cobre `(instance_id, phone, sent_at DESC) WHERE direction='inbound'` em `whatsapp_messages` (confirmado por grep em todas as migrations — os únicos índices existentes são chaveados por `org_id` ou `lead_id`). O erro `outside_24h_window` já está mapeado (`_shared/whatsapp/meta-errors.ts:21`, código Meta `131047`) e já tem label em `_shared/send-errors.ts` — só falta o enforcement PRÓ-ATIVO (hoje só reagiria DEPOIS que a Meta rejeitasse).

**Como o erro de janela chega no `catch` de `send-whatsapp/index.ts` (achado importante pra Task 6):** o catch (`:1667-1680` modo multi, espelho no legado) faz `classifyMetaError(err.message)`, que espera `err.message` ser uma STRING JSON no formato `{"error":{"code":N}}`. Reusar esse pipeline inteiro (sem inventar um caminho de erro novo) significa: quando a janela estiver fechada, jogar `throw new Error(JSON.stringify({error:{code:131047, message:'...'}}))` — o catch existente já classifica isso como `outside_24h_window` automaticamente, com o label certo, sem tocar em nenhuma lógica de retry/notificação.

**Campanha NÃO tem noção de template hoje** (confirmado por grep em `campaigns`/`campaign_steps` — zero coluna relacionada). O que existe com nome parecido (`platform_campaign_templates`, `send-platform-campaign/index.ts`) é um sistema TOTALMENTE diferente (broadcast do superadmin pra orgs clientes) — não confundir os dois.

**Auth pattern pra Edge Function nova** (Task 7): mirror exato de `manage-whatsapp-instance/index.ts:34-90` — JWT via `anonClient.auth.getUser(jwt)`, lookup de `profiles(org_id, role, permissions)`, checar `role IN ('owner','admin')`, `hasPermission(profile, 'can_access_connections')`, `requireActiveSubscription(supabase, org_id)`.

**Org de teste pra qualquer verificação ao vivo:** `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin"), instância Meta `e18c0700-7e62-430d-ad36-6e98b527fe58` ("Head 7", `meta-1333247149872650`) — já validada em produção no Bloco A.

---

### Task 1: Migration — `parameter_format` + índice de janela de 24h

**Files:**
- Create: `supabase/migrations/521_whatsapp_templates_named_params_and_24h_window.sql`

- [x] **Step 1: Escrever a migration**

```sql
-- Migration 521 — Bloco C (Templates + janela de 24h) da integração com a
-- API oficial do WhatsApp (Meta Cloud API).
--
-- 1) parameter_format em whatsapp_templates: a Meta permite templates com
--    parâmetros NOMEADOS ({{nome}}) ou POSICIONAIS ({{1}}) -- a distinção
--    vem do template em si (templates criados pelo cliente direto no
--    painel da Meta podem vir POSITIONAL), não é uma escolha nossa no
--    momento do envio. Default POSITIONAL: é o caso mais conservador pra
--    um template recém-criado localmente (draft) que ainda não foi
--    sincronizado com um valor confirmado.
--
-- 2) Índice parcial pra achar rápido a última mensagem inbound de um
--    instance_id+phone -- é a fonte da checagem de janela de 24h (C.3),
--    que roda no momento do envio (síncrono, bloqueia o disparo até
--    responder) e por isso não pode ser lenta. Nenhum índice existente
--    cobre isso -- todos são chaveados por org_id ou lead_id, nunca
--    instance_id+phone+direction juntos (confirmado por grep em todas as
--    migrations existentes).

ALTER TABLE public.whatsapp_templates
  ADD COLUMN parameter_format text NOT NULL DEFAULT 'POSITIONAL'
    CHECK (parameter_format IN ('POSITIONAL', 'NAMED'));

CREATE INDEX idx_whatsapp_messages_instance_phone_inbound
  ON public.whatsapp_messages (instance_id, phone, sent_at DESC)
  WHERE direction = 'inbound';
```

- [x] **Step 2: Dry-run em transação via SSH**

```bash
(echo "BEGIN;"; cat 521_whatsapp_templates_named_params_and_24h_window.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
Expected: `ALTER TABLE`, `CREATE INDEX`, sem erro, termina em `ROLLBACK`. Confirme no output que realmente chegou em `ROLLBACK` (armadilha já documentada no CLAUDE.md: `ADD COLUMN`/`CREATE INDEX` não são garantidos idempotentes se o dry-run rodar por engano fora da transação).

- [x] **Step 3: Commit (a aplicação de verdade em produção fica pra Task 9, junto do deploy)**

```bash
git add supabase/migrations/521_whatsapp_templates_named_params_and_24h_window.sql
git commit -m "feat(whatsapp): migration do Bloco C -- parameter_format e indice de janela 24h

parameter_format em whatsapp_templates distingue templates NAMED de
POSITIONAL (a Meta permite os dois, dependendo de como o template foi
criado). Indice parcial novo em whatsapp_messages -- nenhum indice
existente cobria (instance_id, phone, sent_at) filtrado por
direction='inbound', necessario pra checagem de janela de 24h rodar
rapido no momento do envio.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: `_shared/whatsapp/meta.ts` — adicionar `metaGraphDelete`

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/meta.ts`
- Create: `supabase/functions/_shared/whatsapp/meta.test.ts`

- [x] **Step 1: Escrever o teste primeiro**

```typescript
// supabase/functions/_shared/whatsapp/meta.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { metaGraphDelete } from './meta.ts'

function stubFetch(status: number, body: string) {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => new Response(body, { status })) as any
  return () => { globalThis.fetch = original }
}

function stubFetchCapture(status: number, body: string) {
  const original = globalThis.fetch
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    capturedUrl = url
    capturedInit = init
    return new Response(body, { status })
  }) as any
  return {
    restore: () => { globalThis.fetch = original },
    getCapturedUrl: () => capturedUrl,
    getCapturedInit: () => capturedInit,
  }
}

Deno.test('metaGraphDelete - sucesso retorna ok=true com o corpo cru', async () => {
  const restore = stubFetch(200, '{"success":true}')
  try {
    const result = await metaGraphDelete('/123456/message_templates?name=teste', 'fake-token')
    assertEquals(result.ok, true)
    assertEquals(result.status, 200)
    assertEquals(result.rawBody, '{"success":true}')
  } finally {
    restore()
  }
})

Deno.test('metaGraphDelete - usa metodo DELETE e Bearer no header', async () => {
  const stub = stubFetchCapture(200, '{"success":true}')
  try {
    await metaGraphDelete('/123456/message_templates?name=teste', 'meu-token-123')
    assertEquals(stub.getCapturedInit()?.method, 'DELETE')
    // deno-lint-ignore no-explicit-any
    const headers = stub.getCapturedInit()?.headers as any
    assertEquals(headers.Authorization, 'Bearer meu-token-123')
  } finally {
    stub.restore()
  }
})

Deno.test('metaGraphDelete - falha da Meta retorna ok=false com status real', async () => {
  const restore = stubFetch(400, '{"error":{"code":100,"message":"Invalid parameter"}}')
  try {
    const result = await metaGraphDelete('/123456/message_templates?name=inexistente', 'fake-token')
    assertEquals(result.ok, false)
    assertEquals(result.status, 400)
  } finally {
    restore()
  }
})

Deno.test('metaGraphDelete - erro de rede retorna ok=false status=0', async () => {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { throw new Error('network down') }) as any
  try {
    const result = await metaGraphDelete('/123456/message_templates?name=teste', 'fake-token')
    assertEquals(result.ok, false)
    assertEquals(result.status, 0)
    assertEquals(result.rawBody, 'network down')
  } finally {
    globalThis.fetch = original
  }
})
```

- [x] **Step 2: Rodar o teste pra confirmar que falha**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/meta.test.ts
```
Expected: FAIL — `metaGraphDelete` não existe em `meta.ts`.

- [x] **Step 3: Implementar `metaGraphDelete`**

Adicione ao final de `supabase/functions/_shared/whatsapp/meta.ts`:

```typescript
// A Graph API deleta template por NOME, não por ID (diferente de
// metaGraphPost/metaGraphGet, que operam por ID de recurso) -- confirmado
// na documentação oficial de Message Templates da Meta. `path` já vem com
// a query string montada pelo chamador (mesmo padrão de metaGraphGet, que
// também não tem helper de query string estruturada).
export async function metaGraphDelete(path: string, accessToken: string): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}
```

- [x] **Step 4: Rodar o teste pra confirmar que passa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/meta.test.ts
```
Expected: `4 passed`.

- [x] **Step 5: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/meta.ts
```
Expected: 0 erros (arquivo já existente, mas a mudança é aditiva simples — confirme mesmo assim, sem assumir).

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/meta.ts supabase/functions/_shared/whatsapp/meta.test.ts
git commit -m "feat(whatsapp): adiciona metaGraphDelete para exclusao de templates

A Graph API deleta message_templates por NOME, nao por ID -- diferente
do padrao de metaGraphPost/metaGraphGet. Necessario pro CRUD de
templates do Bloco C (Task 7).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: `_shared/whatsapp/template-params.ts` — mapeamento de parâmetros nomeados/posicionais

**Files:**
- Create: `supabase/functions/_shared/whatsapp/template-params.ts`
- Create: `supabase/functions/_shared/whatsapp/template-params.test.ts`

- [x] **Step 1: Escrever os testes primeiro**

```typescript
// supabase/functions/_shared/whatsapp/template-params.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  buildNamedParameters, buildPositionalParameters,
  extractPositionalPlaceholderNumbers, validateTemplateParameters,
} from './template-params.ts'
import type { MessageVarsLead } from '../message-vars.ts'

const lead: MessageVarsLead = { name: 'João Silva', email: 'joao@example.com', phone: '81999999999', city: 'Recife', category: 'Padaria' }

Deno.test('buildNamedParameters - monta um objeto por variavel com parameter_name', () => {
  const result = buildNamedParameters(['nome', 'empresa'], lead)
  assertEquals(result, [
    { type: 'text', parameter_name: 'nome', text: 'João Silva' },
    { type: 'text', parameter_name: 'empresa', text: 'Padaria' },
  ])
})

Deno.test('buildPositionalParameters - array na ordem exata, sem parameter_name', () => {
  const result = buildPositionalParameters(['nome', 'cidade'], lead)
  assertEquals(result, [
    { type: 'text', text: 'João Silva' },
    { type: 'text', text: 'Recife' },
  ])
})

Deno.test('buildNamedParameters - variavel sem valor no lead usa espaco como fallback (Meta rejeita vazio)', () => {
  const leadSemEmail: MessageVarsLead = { name: 'João', email: null }
  const result = buildNamedParameters(['email'], leadSemEmail)
  assertEquals(result, [{ type: 'text', parameter_name: 'email', text: ' ' }])
})

Deno.test('buildPositionalParameters - variavel desconhecida (fora do vocabulario) tambem usa fallback', () => {
  const result = buildPositionalParameters(['variavel_que_nao_existe'], lead)
  assertEquals(result, [{ type: 'text', text: ' ' }])
})

Deno.test('extractPositionalPlaceholderNumbers - ordena numericamente, nao lexicograficamente', () => {
  const text = 'Olá {{1}}, seu pedido {{10}} chegou no dia {{2}}'
  assertEquals(extractPositionalPlaceholderNumbers(text), [1, 2, 10])
})

Deno.test('extractPositionalPlaceholderNumbers - remove duplicatas', () => {
  const text = '{{1}} e {{1}} de novo, depois {{2}}'
  assertEquals(extractPositionalPlaceholderNumbers(text), [1, 2])
})

Deno.test('extractPositionalPlaceholderNumbers - texto sem placeholder retorna array vazio', () => {
  assertEquals(extractPositionalPlaceholderNumbers('Olá, tudo bem?'), [])
})

Deno.test('validateTemplateParameters - aprova parametros validos', () => {
  const result = validateTemplateParameters([{ type: 'text', parameter_name: 'nome', text: 'João' }])
  assertEquals(result, { valid: true, errors: [] })
})

Deno.test('validateTemplateParameters - rejeita parametro vazio', () => {
  const result = validateTemplateParameters([{ type: 'text', parameter_name: 'nome', text: '' }])
  assertEquals(result.valid, false)
  assertEquals(result.errors.length, 1)
})

Deno.test('validateTemplateParameters - rejeita parametro so com espacos', () => {
  const result = validateTemplateParameters([{ type: 'text', text: '   ' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - rejeita newline', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'linha1\nlinha2' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - rejeita tab', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'a\tb' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - rejeita 4 ou mais espacos seguidos', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'muito    espaço' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - aceita ate 3 espacos seguidos', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'ok   aqui' }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - acumula todos os erros de varios parametros', () => {
  const result = validateTemplateParameters([
    { type: 'text', parameter_name: 'a', text: '' },
    { type: 'text', parameter_name: 'b', text: 'linha\nquebrada' },
  ])
  assertEquals(result.valid, false)
  assertEquals(result.errors.length, 2)
})
```

- [x] **Step 2: Rodar os testes pra confirmar que falham**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/template-params.test.ts
```
Expected: FAIL — módulo `template-params.ts` não existe.

- [x] **Step 3: Implementar `template-params.ts`**

```typescript
// supabase/functions/_shared/whatsapp/template-params.ts
//
// Mapeia as variáveis de lead (mesmo vocabulário de _shared/message-vars.ts:
// {nome} {email} {telefone} {cidade} {empresa} {data} {hora}) para o
// formato components[].parameters[] que a Graph API de ENVIO de template
// exige -- dois modos, dependendo de whatsapp_templates.parameter_format:
//
//   NAMED:      { type: 'text', parameter_name: 'nome', text: 'João' }
//   POSITIONAL: { type: 'text', text: 'João' }  (ordem no array = {{1}},{{2}}...)
//
// `variable_map` (jsonb em whatsapp_templates) é um array de nomes de
// variável NA ORDEM que o template espera -- ex.: ['nome', 'empresa'] pra
// um template com body "Olá {{1}}, aqui é da {{2}}". Pra NAMED, o próprio
// nome dentro de cada {{...}} já É o parameter_name.

import { interpolateVars, type MessageVarsLead } from '../message-vars.ts'

export interface MetaTemplateTextParameter {
  type: 'text'
  parameter_name?: string
  text: string
}

/** Resolve o valor de uma variável nomeada (vocabulário de message-vars.ts) contra um lead. */
function resolveVariable(varName: string, lead: MessageVarsLead): string {
  const placeholder = `{${varName}}`
  const resolved = interpolateVars(placeholder, lead, false)
  // interpolateVars não reconhece a variável -> devolve o {texto} intacto
  // (nenhum .replace() bateu) -- fallback pra string vazia em vez de
  // mandar a chave literal "{variavel}" pra Meta.
  return resolved === placeholder ? '' : resolved
}

/** parameter_format='NAMED' -- um objeto por variável, com parameter_name explícito. */
export function buildNamedParameters(variableMap: string[], lead: MessageVarsLead): MetaTemplateTextParameter[] {
  return variableMap.map(varName => ({
    type: 'text' as const,
    parameter_name: varName,
    // Meta rejeita parâmetro vazio -- espaço é o fallback mínimo válido
    // quando a variável não resolve pra nada (ex.: lead sem e-mail).
    text: resolveVariable(varName, lead) || ' ',
  }))
}

/** parameter_format='POSITIONAL' -- array na ordem exata de variableMap (1º elemento = {{1}}). */
export function buildPositionalParameters(variableMap: string[], lead: MessageVarsLead): MetaTemplateTextParameter[] {
  return variableMap.map(varName => ({
    type: 'text' as const,
    text: resolveVariable(varName, lead) || ' ',
  }))
}

/**
 * Extrai os números de placeholder {{N}} presentes num texto de template,
 * em ordem NUMÉRICA -- nunca lexicográfica. Achado documentado no plano
 * macro (referência: Chatwoot template_processor_service.rb:83): ordenar
 * as chaves como STRING faz "{{10}}" vir antes de "{{2}}", e a Meta aceita
 * isso sem erro, entregando texto com os parâmetros trocados em silêncio.
 */
export function extractPositionalPlaceholderNumbers(templateText: string): number[] {
  const matches = templateText.matchAll(/\{\{(\d+)\}\}/g)
  const numbers = new Set<number>()
  for (const m of matches) numbers.add(Number(m[1]))
  return Array.from(numbers).sort((a, b) => a - b)
}

const HAS_NEWLINE_OR_TAB = /[\n\t]/
const HAS_4_PLUS_SPACES = / {4,}/

export interface TemplateValidationResult {
  valid: boolean
  errors: string[]
}

/**
 * Valida os parâmetros de um componente de template ANTES de submeter pra
 * Meta -- ela rejeita parâmetro vazio, com newline/tab, ou 4+ espaços
 * seguidos (achado do plano macro, mesma classe de validação do Chatwoot
 * populate_template_parameters_service.rb). Roda sobre o valor FINAL já
 * interpolado, como defesa em profundidade além do fallback de espaço em
 * buildNamedParameters/buildPositionalParameters.
 */
export function validateTemplateParameters(parameters: MetaTemplateTextParameter[]): TemplateValidationResult {
  const errors: string[] = []
  parameters.forEach((p, i) => {
    const label = p.parameter_name ?? `posição ${i + 1}`
    if (p.text.trim() === '') errors.push(`Parâmetro "${label}" está vazio`)
    if (HAS_NEWLINE_OR_TAB.test(p.text)) errors.push(`Parâmetro "${label}" contém quebra de linha ou tab`)
    if (HAS_4_PLUS_SPACES.test(p.text)) errors.push(`Parâmetro "${label}" contém 4 ou mais espaços seguidos`)
  })
  return { valid: errors.length === 0, errors }
}
```

- [x] **Step 4: Rodar os testes pra confirmar que passam**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/template-params.test.ts
```
Expected: `15 passed`.

**IMPORTANTE — confirme antes de prosseguir:** verifique a assinatura EXATA de `interpolateVars` em `supabase/functions/_shared/message-vars.ts` (deve ser `interpolateVars(raw: string, lead: MessageVarsLead | null, isGroup: boolean, now?: Date): string`, exportada, junto da interface `MessageVarsLead`). Se o nome de algum campo ou parâmetro divergir do que este arquivo assume, ajuste `resolveVariable` pra bater com a assinatura real — não confie cegamente neste plano.

**Confirmado ao vivo (2026-09-20):** a assinatura real de `interpolateVars` e a interface `MessageVarsLead` batem exatamente com o que este plano assumia (campos `name, email?, phone?, city?, category?`, parâmetros `raw, lead, isGroup, now?`) — zero divergência, nenhum ajuste necessário em `resolveVariable`.

- [x] **Step 5: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/template-params.ts
```
Expected: 0 erros.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/template-params.ts supabase/functions/_shared/whatsapp/template-params.test.ts
git commit -m "feat(whatsapp): mapeamento de parametros nomeados/posicionais pra templates

buildNamedParameters/buildPositionalParameters reusam o vocabulario de
_shared/message-vars.ts (nome/email/telefone/cidade/empresa/data/hora)
em vez de duplicar interpolacao. extractPositionalPlaceholderNumbers
ordena numericamente (nunca lexicograficamente -- {{10}} antes de
{{2}} e um bug real ja documentado em referencias externas).
validateTemplateParameters replica a validacao que a Meta aplica antes
de aceitar um envio (parametro vazio, newline/tab, 4+ espacos).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 4: `_shared/whatsapp/window-check.ts` — checagem de janela de 24h

**Files:**
- Create: `supabase/functions/_shared/whatsapp/window-check.ts`
- Create: `supabase/functions/_shared/whatsapp/window-check.test.ts`

- [x] **Step 1: Escrever os testes primeiro**

```typescript
// supabase/functions/_shared/whatsapp/window-check.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isWithin24hWindow } from './window-check.ts'

// deno-lint-ignore no-explicit-any
function fakeSupabase(sentAt: string | null): any {
  return {
    from() {
      return {
        select() { return this },
        eq() { return this },
        order() { return this },
        limit() { return this },
        maybeSingle: () => Promise.resolve({ data: sentAt ? { sent_at: sentAt } : null }),
      }
    },
  }
}

Deno.test('isWithin24hWindow - true quando ultima inbound foi ha 1 hora', async () => {
  const oneHourAgo = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString()
  const result = await isWithin24hWindow(fakeSupabase(oneHourAgo), 'inst-1', '5581999999999')
  assertEquals(result, true)
})

Deno.test('isWithin24hWindow - false quando ultima inbound foi ha 25 horas', async () => {
  const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  const result = await isWithin24hWindow(fakeSupabase(twentyFiveHoursAgo), 'inst-1', '5581999999999')
  assertEquals(result, false)
})

Deno.test('isWithin24hWindow - false quando nunca houve mensagem inbound', async () => {
  const result = await isWithin24hWindow(fakeSupabase(null), 'inst-1', '5581999999999')
  assertEquals(result, false)
})

Deno.test('isWithin24hWindow - dentro do limite (23h59) ainda conta como aberta', async () => {
  const justInside = new Date(Date.now() - (24 * 60 * 60 * 1000 - 60_000)).toISOString() // 1 min dentro do limite
  const result = await isWithin24hWindow(fakeSupabase(justInside), 'inst-1', '5581999999999')
  assertEquals(result, true)
})
```

- [x] **Step 2: Rodar os testes pra confirmar que falham**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/window-check.test.ts
```
Expected: FAIL — módulo não existe.

- [x] **Step 3: Implementar `window-check.ts`**

```typescript
// supabase/functions/_shared/whatsapp/window-check.ts
//
// Janela de 24h da Meta Cloud API (Customer Service Window): mensagem de
// texto livre só pode ser enviada dentro de 24h da ÚLTIMA mensagem que o
// LEAD mandou pra empresa. Fora da janela, só template passa -- texto
// livre fora da janela é rejeitado pela Meta com o erro 131047
// (já mapeado como 'outside_24h_window' em _shared/whatsapp/meta-errors.ts).
// Esta checagem roda ANTES do envio (proativa) pra nunca desperdiçar uma
// chamada de rede que a Meta rejeitaria de qualquer forma -- índice
// dedicado criado na migration 521
// (idx_whatsapp_messages_instance_phone_inbound).

const WINDOW_HOURS = 24

// deno-lint-ignore no-explicit-any
export async function isWithin24hWindow(supabase: any, instanceId: string, phone: string): Promise<boolean> {
  const { data } = await supabase
    .from('whatsapp_messages')
    .select('sent_at')
    .eq('instance_id', instanceId)
    .eq('phone', phone)
    .eq('direction', 'inbound')
    .order('sent_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!data?.sent_at) return false

  const lastInboundMs = new Date(data.sent_at).getTime()
  const cutoffMs = Date.now() - WINDOW_HOURS * 60 * 60 * 1000
  return lastInboundMs >= cutoffMs
}
```

- [x] **Step 4: Rodar os testes pra confirmar que passam**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/window-check.test.ts
```
Expected: `4 passed`.

- [x] **Step 5: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/window-check.ts
```
Expected: 0 erros.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/window-check.ts supabase/functions/_shared/whatsapp/window-check.test.ts
git commit -m "feat(whatsapp): checagem proativa da janela de 24h

isWithin24hWindow consulta a ultima mensagem inbound daquele
instance_id+phone e compara com o limite de 24h da Meta -- usa o
indice parcial novo da migration 521. Ainda nao esta ligada a nenhum
fluxo de envio (Task 6).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 5: Estender `sendViaMetaOfficial` para suportar `type: 'template'`

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/provider.ts`
- Modify: `supabase/functions/_shared/whatsapp/provider.test.ts`

- [x] **Step 1: Ler o arquivo real antes de editar**

Leia `supabase/functions/_shared/whatsapp/provider.ts` e `provider.test.ts` inteiros. Confirme a assinatura exata de `MetaSendParams`, `MetaSendResult`, `sendViaMetaOfficial`, e os nomes dos helpers de teste já existentes (`fakeSupabase`, `stubFetch`, `stubFetchCapture` — mencionados em código anterior desta mesma sessão, mas confirme os nomes/assinaturas reais lendo o arquivo, não confiando de memória).

- [x] **Step 2: Escrever os testes novos primeiro**

Adicione ao final de `provider.test.ts` (reusando os helpers já existentes no arquivo — ajuste os nomes se divergirem do que está abaixo):

```typescript
import { buildPositionalParameters } from './template-params.ts'

Deno.test('sendViaMetaOfficial - com params.template monta body type=template', async () => {
  const stub = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.TEMPLATE123' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1',
      phoneNumberId: '123456',
      to: '5581999999999',
      template: {
        name: 'boas_vindas',
        language: 'pt_BR',
        components: [{ type: 'body', parameters: buildPositionalParameters(['nome'], { name: 'João' }) }],
      },
    })
    assertEquals(result.ok, true)
    assertEquals(result.waMessageId, 'wamid.TEMPLATE123')
    const capturedBody = JSON.parse(stub.getCapturedInit()?.body as string)
    assertEquals(capturedBody.type, 'template')
    assertEquals(capturedBody.template.name, 'boas_vindas')
    assertEquals(capturedBody.template.language, { code: 'pt_BR' })
    assertEquals(capturedBody.template.components, [{ type: 'body', parameters: [{ type: 'text', text: 'João' }] }])
  } finally {
    stub.restore()
  }
})

Deno.test('sendViaMetaOfficial - params.template tem prioridade sobre text/mediaUrl se ambos vierem', async () => {
  const stub = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.X' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1', phoneNumberId: '123456', to: '5581999999999',
      text: 'isso nunca deveria ser enviado',
      template: { name: 'algum_template', language: 'pt_BR', components: [] },
    })
    const capturedBody = JSON.parse(stub.getCapturedInit()?.body as string)
    assertEquals(capturedBody.type, 'template')
    assertEquals('text' in capturedBody, false)
  } finally {
    stub.restore()
  }
})

Deno.test('sendViaMetaOfficial - parametros invalidos no template bloqueiam o envio sem chamar a Meta', async () => {
  const stub = stubFetchCapture({ ok: true, status: 200, body: '{}' })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1', phoneNumberId: '123456', to: '5581999999999',
      template: {
        name: 'boas_vindas', language: 'pt_BR',
        components: [{ type: 'body', parameters: [{ type: 'text', text: '' }] }],
      },
    })
    assertEquals(result.ok, false)
    assertEquals(stub.getCapturedUrl(), '') // fetch nunca foi chamado
  } finally {
    stub.restore()
  }
})
```

**IMPORTANTE:** ajuste esses testes pra bater com o formato REAL de `fakeSupabase`/`stubFetchCapture` já existentes no arquivo (o texto acima é uma aproximação baseada em padrões já vistos nesta sessão, mas o arquivo real pode ter assinatura ligeiramente diferente — leia primeiro, ajuste depois, não insista em colar literalmente se não bater).

- [x] **Step 3: Rodar os testes pra confirmar que falham**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/provider.test.ts
```
Expected: FAIL — `params.template` não é reconhecido, tipo não bate.

- [x] **Step 4: Implementar o suporte a `type: 'template'`**

Localize a interface `MetaSendParams` em `provider.ts` e adicione o campo novo:

```typescript
import { validateTemplateParameters, type MetaTemplateTextParameter } from './template-params.ts'

export interface MetaTemplateComponent {
  type: 'body' | 'header' | 'button'
  sub_type?: string
  index?: string
  parameters?: MetaTemplateTextParameter[]
}

export interface MetaTemplateParams {
  name: string
  language: string
  components: MetaTemplateComponent[]
}

export interface MetaSendParams {
  instanceId: string
  phoneNumberId: string
  to: string
  text?: string
  mediaUrl?: string
  mediaType?: 'image' | 'video' | 'document' | 'audio'
  template?: MetaTemplateParams
}
```

Localize o trecho que monta `body` dentro de `sendViaMetaOfficial` (o branch `if (params.mediaUrl && params.mediaType) { ... } else { ... type: 'text' ... }`) e adicione o branch de template ANTES dos outros dois, com validação prévia:

```typescript
  const body: Record<string, unknown> = { messaging_product: 'whatsapp', to: params.to }
  if (params.template) {
    // Valida TODOS os parâmetros de TODOS os componentes antes de gastar
    // uma chamada de rede -- a Meta rejeitaria de qualquer forma, e um
    // 400 da Graph API custa uma tentativa/retry desperdiçada.
    const allParams = params.template.components.flatMap(c => c.parameters ?? [])
    const validation = validateTemplateParameters(allParams)
    if (!validation.valid) {
      return { ok: false, status: 0, rawError: `Parâmetros de template inválidos: ${validation.errors.join('; ')}` }
    }
    body.type = 'template'
    body.template = {
      name: params.template.name,
      language: { code: params.template.language },
      components: params.template.components,
    }
  } else if (params.mediaUrl && params.mediaType) {
    body.type = params.mediaType
    const mediaObject: Record<string, unknown> = { link: params.mediaUrl }
    if (params.text && params.mediaType !== 'audio') mediaObject.caption = params.text
    body[params.mediaType] = mediaObject
  } else {
    body.type = 'text'
    body.text = { body: params.text ?? '' }
  }
```

Confirme que esse `return` precoce (antes de buscar `accessToken`/chamar `metaGraphPost`) está posicionado corretamente em relação ao resto da função real — se a busca do token já aconteceu ANTES desse ponto no código real, mova a validação pra rodar logo no início da função, antes de qualquer chamada de rede (inclusive a busca de token via RPC), pra não desperdiçar nem essa chamada.

- [x] **Step 5: Rodar os testes pra confirmar que passam**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp/provider.test.ts
```
Expected: todos os testes (os já existentes + os 3 novos) passando.

- [x] **Step 6: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/provider.ts
```
Expected: 0 erros.

- [x] **Step 7: Commit**

```bash
git add supabase/functions/_shared/whatsapp/provider.ts supabase/functions/_shared/whatsapp/provider.test.ts
git commit -m "feat(whatsapp): sendViaMetaOfficial suporta envio de template

Terceiro branch (alem de midia e texto) monta type='template' com
name/language/components. Valida todos os parametros ANTES de chamar
a Graph API -- evita gastar uma chamada de rede num payload que a
Meta rejeitaria de qualquer forma. Template tem prioridade se
text/mediaUrl vierem preenchidos junto (nunca deveria acontecer na
pratica, mas o comportamento e deterministico).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 6: Enforcement da janela de 24h em `send-whatsapp/index.ts`

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (2 pontos — modo multi e modo legado)

- [x] **Step 1: Ler o estado real dos 2 call-sites antes de editar**

Releia `supabase/functions/send-whatsapp/index.ts` ao redor de `isMetaOfficialInst` (por volta da linha 1499, dentro do bloco `if (isMetaOfficialInst) {`) e `isMetaOfficialLegacy` (por volta da linha 2433). Confirme que o `try` que envolve a chamada a `sendViaMetaOfficial` é o MESMO `try` cujo `catch` (por volta de 1667 no modo multi) já faz `classifyMetaError(err.message)` quando `isMetaOfficialInst` é true. Isso é o que permite reusar o pipeline de erro sem inventar um caminho novo.

- [x] **Step 2: Adicionar o import**

No topo do arquivo, localize os imports de `_shared/whatsapp/` e adicione:

```typescript
import { isWithin24hWindow } from '../_shared/whatsapp/window-check.ts'
```

- [x] **Step 3: Modo multi-instância — adicionar a checagem antes do envio**

Localize (dentro do branch `if (isMetaOfficialInst) {`, ANTES da chamada a `sendViaMetaOfficial`):

```typescript
          if (isMetaOfficialInst) {
            const metaResultMulti = await sendViaMetaOfficial(supabase, {
```

Substitua por:

```typescript
          if (isMetaOfficialInst) {
            // WhatsApp API Oficial (Bloco C): janela de 24h -- texto livre
            // só pode ser enviado dentro de 24h da última mensagem que o
            // LEAD mandou pra empresa. Nenhuma campanha ainda especifica
            // "usar template" (isso é Bloco F, schema de campanha↔template
            // ainda não existe) -- por isso hoje esta checagem sempre roda
            // pra qualquer envio Meta em modo multi. Reusa o pipeline de
            // erro existente: joga um erro no MESMO shape que a Graph API
            // usaria (código 131047), e o catch abaixo (`classifyMetaError`)
            // já sabe classificar isso como 'outside_24h_window' sem
            // nenhuma mudança na lógica de retry/notificação.
            const withinWindowMulti = await isWithin24hWindow(supabase, config.instance_id, phone)
            if (!withinWindowMulti) {
              throw new Error(JSON.stringify({
                error: { code: 131047, message: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' },
              }))
            }
            const metaResultMulti = await sendViaMetaOfficial(supabase, {
```

- [x] **Step 4: Modo legado — mesma mudança**

Localize (dentro do branch `if (isMetaOfficialLegacy) {`, ANTES da chamada a `sendViaMetaOfficial`):

```typescript
        if (isMetaOfficialLegacy) {
          const metaResultLegacy = await sendViaMetaOfficial(supabase, {
```

Substitua por:

```typescript
        if (isMetaOfficialLegacy) {
          // WhatsApp API Oficial (Bloco C): ver comentário equivalente no
          // modo multi-instância acima.
          const withinWindowLegacy = await isWithin24hWindow(supabase, instance!.id, phone)
          if (!withinWindowLegacy) {
            throw new Error(JSON.stringify({
              error: { code: 131047, message: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' },
            }))
          }
          const metaResultLegacy = await sendViaMetaOfficial(supabase, {
```

**IMPORTANTE:** confirme os nomes exatos das variáveis (`config.instance_id`/`instance!.id`, `phone`) contra o código real ao redor — já foram usados EXATAMENTE assim nos INSERTs de outbound do Bloco A (Task 12), então devem bater, mas releia antes de colar.

- [x] **Step 5: `deno check` comparado ao baseline**

Este é um arquivo GRANDE com erros de baseline conhecidos e aceitáveis. NUNCA assuma 0 erros — compare a CONTAGEM:

```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: sem diferença (nenhum erro NOVO). Rode `git status --short` antes do stash pra confirmar que só o arquivo que você modificou está sujo.

- [x] **Step 6: Rodar a suíte completa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions
```
Expected: nenhum teste quebrado em relação ao baseline (confirme o número exato antes de mexer, caso tenha divergido do 495 conhecido no fim do Bloco A).

- [x] **Step 7: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "fix(whatsapp): enforcement proativo da janela de 24h no envio via Meta

Antes de cada chamada a sendViaMetaOfficial (multi e legado), checa se
o lead respondeu nas ultimas 24h -- fora da janela, joga o mesmo erro
131047 que a Meta usaria, reaproveitando o classifyMetaError ja
existente no catch (outside_24h_window, sem mudar logica de
retry/notificacao). Ainda nao ha caminho de campanha usar template
(Bloco F) -- todo envio de texto livre passa por esta checagem hoje.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 7: Edge Function `manage-whatsapp-templates` — CRUD + sincronização com a Meta

**Files:**
- Create: `supabase/functions/manage-whatsapp-templates/index.ts`

- [x] **Step 1: Ler o padrão de autenticação de `manage-whatsapp-instance/index.ts` antes de escrever**

Releia `supabase/functions/manage-whatsapp-instance/index.ts` linhas 1-90 inteiras (já citado no "Antes de começar" deste plano) — confirme que o padrão de auth (JWT via anon client, profile, role, `hasPermission`, `requireActiveSubscription`) bate exatamente com o que está descrito abaixo antes de copiar.

Confirmado ao vivo (2026-09-20): padrão bate 100% com o texto do plano — JWT via `anonClient.auth.getUser(jwt)`, lookup `profiles(org_id, role, permissions)`, `role IN ('owner','admin')`, `hasPermission(profile, 'can_access_connections')`, `requireActiveSubscription(supabase, org_id)` retornando `Response | null`. `hasPermission(profile, key)` e `requireActiveSubscription(supabase, orgId)` têm exatamente as assinaturas assumidas; `logError(supabase, { functionName, error, context?, orgId?, severity? })` idem; `get_meta_token(p_instance_id uuid)` confirmado por grep em migrations/515 e nos usos em `provider.ts`/`meta-whatsapp-webhook`; colunas de `whatsapp_templates` (516+521) batem exatamente; `metaGraphPost`/`metaGraphGet`/`metaGraphDelete` em `_shared/whatsapp/meta.ts` têm a assinatura `(path, accessToken, body?) => Promise<{ok, status, rawBody}>`. Nenhuma divergência encontrada — nenhum ajuste necessário no código do plano.

- [x] **Step 2: Escrever a Edge Function completa**

```typescript
// supabase/functions/manage-whatsapp-templates/index.ts
//
// CRUD de templates da API oficial do WhatsApp (Bloco C) -- mirror do
// padrão de auth de manage-whatsapp-instance/index.ts (JWT de usuário
// comum, owner/admin da org, permissão can_access_connections).
//
// 4 ações, todas via POST com {action, ...}:
//   create  -- INSERT local, status='draft', sem chamar a Meta
//   submit  -- POST /{waba_id}/message_templates, marca 'pending'
//   sync    -- GET /{waba_id}/message_templates (paginado), atualiza status
//   delete  -- DELETE por nome na Meta (se já submetido) + DELETE local
//
// Sem UI ainda (Bloco F) -- chamado diretamente hoje, mesma filosofia do
// webhook do Bloco A (infraestrutura pronta, consumidor depois).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'
import { metaGraphPost, metaGraphGet, metaGraphDelete } from '../_shared/whatsapp/meta.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

type Action = 'create' | 'submit' | 'sync' | 'delete'
type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
type ParameterFormat = 'POSITIONAL' | 'NAMED'

interface RequestBody {
  action: Action
  instance_id?: string
  template_id?: string
  name?: string
  language?: string
  category?: TemplateCategory
  parameter_format?: ParameterFormat
  components?: unknown[]
  variable_map?: string[]
}

// Meta exige nome em minúsculo, sem espaço, só letras/números/underscore.
const TEMPLATE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,511}$/
const VALID_CATEGORIES: TemplateCategory[] = ['MARKETING', 'UTILITY', 'AUTHENTICATION']

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return jsonResponse({ error: 'Não autenticado' }, 401)

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)
  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
  if (authErr || !user) return jsonResponse({ error: 'Token inválido' }, 401)

  const { data: profile } = await supabase.from('profiles').select('org_id, role, permissions').eq('id', user.id).single()
  if (!profile) return jsonResponse({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return jsonResponse({ error: 'Apenas administradores podem gerenciar templates' }, 403)
  }
  if (!hasPermission(profile, 'can_access_connections')) {
    return jsonResponse({ error: 'Você não tem permissão para gerenciar conexões' }, 403)
  }

  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  let body: RequestBody
  try {
    body = await req.json() as RequestBody
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400)
  }

  try {
    switch (body.action) {
      case 'create':
        return await handleCreate(supabase, profile.org_id, body)
      case 'submit':
        return await handleSubmit(supabase, profile.org_id, body)
      case 'sync':
        return await handleSync(supabase, profile.org_id, body)
      case 'delete':
        return await handleDelete(supabase, profile.org_id, body)
      default:
        return jsonResponse({ error: '"action" inválida' }, 400)
    }
  } catch (err) {
    await logError(supabase, { functionName: 'manage-whatsapp-templates', error: err, orgId: profile.org_id })
    console.error('[manage-whatsapp-templates] erro inesperado:', err instanceof Error ? err.message : String(err))
    return jsonResponse({ error: 'Erro interno' }, 500)
  }
})

// deno-lint-ignore no-explicit-any
async function getInstanceForOrg(supabase: any, orgId: string, instanceId: string) {
  const { data } = await supabase
    .from('whatsapp_instances')
    .select('id, org_id, waba_id')
    .eq('id', instanceId).eq('org_id', orgId).eq('provider', 'meta_official')
    .maybeSingle()
  return data
}

// deno-lint-ignore no-explicit-any
async function handleCreate(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { instance_id, name, language, category, parameter_format, components, variable_map } = body
  if (!instance_id || !name || !language || !category || !components || !variable_map) {
    return jsonResponse({ error: 'Campos obrigatórios: instance_id, name, language, category, components, variable_map' }, 400)
  }
  if (!TEMPLATE_NAME_PATTERN.test(name)) {
    return jsonResponse({ error: 'Nome do template deve ser minúsculo, começar com letra, e só ter letras/números/underscore' }, 400)
  }
  if (!VALID_CATEGORIES.includes(category)) {
    return jsonResponse({ error: `Categoria inválida -- use uma de: ${VALID_CATEGORIES.join(', ')}` }, 400)
  }
  const instance = await getInstanceForOrg(supabase, orgId, instance_id)
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const { data, error } = await supabase.from('whatsapp_templates').insert({
    org_id: orgId, instance_id, name, language, category,
    parameter_format: parameter_format ?? 'POSITIONAL',
    components, variable_map, status: 'draft',
  }).select('id').single()

  if (error) {
    // Índice único (instance_id, name, language) -- nome+idioma já existe pra essa instância.
    if (error.code === '23505') return jsonResponse({ error: 'Já existe um template com esse nome e idioma nessa instância' }, 409)
    console.error('[manage-whatsapp-templates] falha ao criar draft:', error.message)
    return jsonResponse({ error: 'Falha ao criar template' }, 500)
  }
  return jsonResponse({ id: data.id, status: 'draft' })
}

// deno-lint-ignore no-explicit-any
async function handleSubmit(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)

  const { data: tpl } = await supabase.from('whatsapp_templates')
    .select('id, instance_id, name, language, category, components, status')
    .eq('id', template_id).eq('org_id', orgId).maybeSingle()
  if (!tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)
  if (!['draft', 'rejected'].includes(tpl.status)) {
    return jsonResponse({ error: `Template com status "${tpl.status}" não pode ser submetido de novo` }, 409)
  }

  const { data: instance } = await supabase.from('whatsapp_instances')
    .select('id, waba_id').eq('id', tpl.instance_id).eq('org_id', orgId).maybeSingle()
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  const result = await metaGraphPost(`/${encodeURIComponent(instance.waba_id)}/message_templates`, accessToken as string, {
    name: tpl.name, language: tpl.language, category: tpl.category, components: tpl.components,
  })

  if (!result.ok) {
    console.error('[manage-whatsapp-templates] Meta rejeitou submissão:', result.status, result.rawBody)
    return jsonResponse({ error: 'A Meta rejeitou a submissão do template', detail: result.rawBody }, 502)
  }

  let metaTemplateId: string | null = null
  try {
    metaTemplateId = (JSON.parse(result.rawBody) as { id?: string }).id ?? null
  } catch { /* rawBody não era JSON válido -- segue sem meta_template_id, sync corrige depois */ }

  const { error: updateErr } = await supabase.from('whatsapp_templates')
    .update({ status: 'pending', meta_template_id: metaTemplateId, synced_at: new Date().toISOString() })
    .eq('id', template_id)
  if (updateErr) console.error('[manage-whatsapp-templates] falha ao gravar status pending:', updateErr.message)

  return jsonResponse({ id: template_id, status: 'pending', meta_template_id: metaTemplateId })
}

const META_STATUS_MAP: Record<string, string> = {
  APPROVED: 'approved', REJECTED: 'rejected', PENDING: 'pending', PAUSED: 'paused', DISABLED: 'disabled',
}

// deno-lint-ignore no-explicit-any
async function handleSync(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { instance_id } = body
  if (!instance_id) return jsonResponse({ error: 'instance_id é obrigatório' }, 400)

  const instance = await getInstanceForOrg(supabase, orgId, instance_id)
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  let syncedCount = 0
  let after: string | null = null
  // Teto de páginas -- defesa contra loop infinito se a Graph API devolver
  // um cursor `after` que nunca termina (não deveria acontecer, mas nunca
  // confiar em paginação de terceiro sem um limite duro).
  for (let page = 0; page < 20; page++) {
    const query = after ? `?limit=100&after=${encodeURIComponent(after)}` : '?limit=100'
    const result = await metaGraphGet(`/${encodeURIComponent(instance.waba_id)}/message_templates${query}`, accessToken as string)
    if (!result.ok) {
      console.error('[manage-whatsapp-templates] falha ao sincronizar (Meta):', result.status, result.rawBody)
      return jsonResponse({ error: 'Falha ao sincronizar com a Meta', detail: result.rawBody, synced_count: syncedCount }, 502)
    }

    let parsed: { data?: Array<{ id: string; name: string; language: string; status: string; rejected_reason?: string }>; paging?: { cursors?: { after?: string } } }
    try {
      parsed = JSON.parse(result.rawBody)
    } catch {
      return jsonResponse({ error: 'Resposta inesperada da Meta (JSON inválido)', synced_count: syncedCount }, 502)
    }

    for (const remote of parsed.data ?? []) {
      const mappedStatus = META_STATUS_MAP[remote.status] ?? null
      if (!mappedStatus) continue
      const { error: upsertErr } = await supabase.from('whatsapp_templates')
        .update({ status: mappedStatus, rejection_reason: remote.rejected_reason ?? null, meta_template_id: remote.id, synced_at: new Date().toISOString() })
        .eq('instance_id', instance_id).eq('name', remote.name).eq('language', remote.language)
      if (upsertErr) console.error(`[manage-whatsapp-templates] falha ao atualizar template ${remote.name}/${remote.language}:`, upsertErr.message)
      else syncedCount++
    }

    after = parsed.paging?.cursors?.after ?? null
    if (!after) break
  }

  return jsonResponse({ synced_count: syncedCount })
}

// deno-lint-ignore no-explicit-any
async function handleDelete(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)

  const { data: tpl } = await supabase.from('whatsapp_templates')
    .select('id, instance_id, name, meta_template_id').eq('id', template_id).eq('org_id', orgId).maybeSingle()
  if (!tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)

  // Nunca submetido à Meta (draft puro) -- só apaga local, sem chamada de rede.
  if (!tpl.meta_template_id) {
    const { error: delErr } = await supabase.from('whatsapp_templates').delete().eq('id', template_id)
    if (delErr) return jsonResponse({ error: 'Falha ao excluir template' }, 500)
    return jsonResponse({ deleted: true })
  }

  const { data: instance } = await supabase.from('whatsapp_instances')
    .select('id, waba_id').eq('id', tpl.instance_id).eq('org_id', orgId).maybeSingle()
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  // A Graph API deleta por NOME, não por ID (metaGraphDelete, Task 2).
  const result = await metaGraphDelete(`/${encodeURIComponent(instance.waba_id)}/message_templates?name=${encodeURIComponent(tpl.name)}`, accessToken as string)
  if (!result.ok) {
    // Nunca apaga o registro local se a Meta falhar -- órfão na Meta com
    // nenhum registro local causaria conflito de nome numa recriação futura.
    console.error('[manage-whatsapp-templates] falha ao excluir na Meta:', result.status, result.rawBody)
    return jsonResponse({ error: 'A Meta não confirmou a exclusão -- tente de novo', detail: result.rawBody }, 502)
  }

  const { error: delErr } = await supabase.from('whatsapp_templates').delete().eq('id', template_id)
  if (delErr) {
    console.error('[manage-whatsapp-templates] excluído na Meta mas falhou localmente:', delErr.message)
    return jsonResponse({ error: 'Excluído na Meta, mas falhou ao remover localmente -- rode "sync" pra corrigir' }, 500)
  }
  return jsonResponse({ deleted: true })
}
```

- [x] **Step 3: Confirmar RPC e assinaturas usadas**

Confirme (grep, sem executar nada) que `get_meta_token(p_instance_id uuid)` existe exatamente com esse nome de parâmetro (já usado em `_shared/whatsapp/provider.ts` e `meta-whatsapp-webhook/index.ts` — deve bater). Confirme que `hasPermission`/`requireActiveSubscription`/`logError` têm as assinaturas usadas acima (mesmo padrão de `manage-whatsapp-instance/index.ts`).

Confirmado (ver detalhe no Step 1) — tudo bate, sem divergência.

- [x] **Step 4: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/manage-whatsapp-templates/index.ts
```
Expected: 0 erros (arquivo novo).

Resultado real: `Check supabase/functions/manage-whatsapp-templates/index.ts` — 0 erros. Suíte completa também rodada (`deno test ... supabase/functions`): `522 passed | 0 failed`, sem regressão.

- [x] **Step 5: Commit**

```bash
git add supabase/functions/manage-whatsapp-templates/index.ts
git commit -m "feat(whatsapp): Edge Function de CRUD e sincronizacao de templates

4 acoes (create/submit/sync/delete), auth identica a
manage-whatsapp-instance (JWT + owner/admin + can_access_connections).
submit envia pra Graph API e marca pending; sync pagina
GET /{waba_id}/message_templates e atualiza status/rejection_reason;
delete remove por NOME na Meta (unico jeito que a API aceita) antes de
remover localmente -- nunca apaga local se a Meta falhar, pra nao
orfanizar um template que ainda existe la. Sem UI ainda (Bloco F).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 8: Suíte completa + `deno check` de todos os arquivos do bloco

**Files:** nenhum novo — só verificação.

- [x] **Step 1: Rodar a suíte completa**

Confirmado (2026-09-20): `522 passed | 0 failed` — bate com o esperado (521 no fim da Task 6 + 1 teste novo de fail-open em `window-check.test.ts` adicionado após o achado MEDIUM da revisão da Task 6).

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions
```
Expected: nenhum teste quebrado em relação ao baseline conhecido (495 no fim do Bloco A + os novos testes das Tasks 2-5 deste bloco).

- [x] **Step 2: `deno check` de todos os arquivos novos/modificados deste bloco**

Confirmado: os 5 arquivos abaixo — 0 erros cada. `send-whatsapp/index.ts` — 16 erros, idêntico ao baseline pré-existente já confirmado durante a revisão da Task 6 (mesmos 16 erros, nenhum novo).

```bash
deno check --config supabase/functions/deno.json \
  supabase/functions/_shared/whatsapp/meta.ts \
  supabase/functions/_shared/whatsapp/template-params.ts \
  supabase/functions/_shared/whatsapp/window-check.ts \
  supabase/functions/_shared/whatsapp/provider.ts \
  supabase/functions/manage-whatsapp-templates/index.ts
```
Expected: 0 erros (todos são arquivos novos ou com mudança aditiva simples, sem baseline de erro aceitável aqui).

```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: sem diferença (`send-whatsapp/index.ts` é grande, com baseline de erro conhecido).

- [x] **Step 3: Se algo quebrou, corrigir antes de prosseguir**

Nada quebrou — sem commit de código nesta task, só verificação.

Não há commit nesta task se tudo já estiver verde — é checagem, não mudança de código. Se algo precisar de correção, faça o fix e commite normalmente descrevendo o que quebrou.

---

### Task 9: Deploy em produção e teste funcional ao vivo

**Files:** nenhum novo — deploy + teste.

- [ ] **Step 1: Pausa obrigatória — aguardar confirmação explícita do usuário**

**PARE AQUI.** Antes de aplicar a migration em produção ou fazer deploy, pergunte ao usuário e aguarde uma resposta explícita afirmativa nesta conversa.

- [ ] **Step 2: Aplicar a migration 521 em produção**

```bash
cat 521_whatsapp_templates_named_params_and_24h_window.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
Confirme com uma query real:
```sql
SELECT column_name FROM information_schema.columns WHERE table_name='whatsapp_templates' AND column_name='parameter_format';
SELECT indexname FROM pg_indexes WHERE tablename='whatsapp_messages' AND indexname='idx_whatsapp_messages_instance_phone_inbound';
```
Expected: as duas queries retornam 1 linha cada.

- [ ] **Step 3: Deploy das Edge Functions tocadas**

Arquivos a subir: `_shared/whatsapp/meta.ts`, `_shared/whatsapp/template-params.ts` (novo), `_shared/whatsapp/window-check.ts` (novo), `_shared/whatsapp/provider.ts`, `send-whatsapp/index.ts`, `manage-whatsapp-templates/index.ts` (novo — precisa `mkdir -p` no servidor antes de copiar, mesmo padrão do `meta-whatsapp-webhook` no Bloco A). Usar o script Python com paramiko já estabelecido (`docs/runbooks/deploy-backend-vps.md`), com backup `.bak_<timestamp>` de cada arquivo EXISTENTE antes de sobrescrever, depois `docker compose ... restart functions` (os 3 `-f`, com `-p dizpara_supabase`).

- [ ] **Step 4: Boot-health-check**

```bash
for fn in send-whatsapp manage-whatsapp-templates; do
  curl -s -o /dev/null -w "$fn: HTTP %{http_code}\n" -X POST "https://api.dizpara.com/functions/v1/$fn" -H "Content-Type: application/json" -d "{}"
done
```
Expected: `401` nos dois (sem JWT) — nunca `500`.

- [ ] **Step 5: Teste funcional ao vivo — criar e submeter um template de teste**

Usando um JWT real de um usuário da org de teste (`1ebf2337-4e4e-4180-839b-3da2a7218f77`, instância `e18c0700-7e62-430d-ad36-6e98b527fe58`):

```bash
curl -s -X POST "https://api.dizpara.com/functions/v1/manage-whatsapp-templates" \
  -H "Authorization: Bearer <JWT_REAL>" -H "Content-Type: application/json" \
  -d '{"action":"create","instance_id":"e18c0700-7e62-430d-ad36-6e98b527fe58","name":"teste_bloco_c","language":"pt_BR","category":"UTILITY","parameter_format":"NAMED","components":[{"type":"BODY","text":"Olá {{nome}}, este é um teste do Bloco C."}],"variable_map":["nome"]}'
```
Expected: `{"id":"<uuid>","status":"draft"}`. Anote o `id` retornado.

```bash
curl -s -X POST "https://api.dizpara.com/functions/v1/manage-whatsapp-templates" \
  -H "Authorization: Bearer <JWT_REAL>" -H "Content-Type: application/json" \
  -d '{"action":"submit","template_id":"<uuid retornado acima>"}'
```
Expected: `{"id":"<uuid>","status":"pending","meta_template_id":"<id numérico da Meta>"}`. Se a Meta rejeitar (`502`), leia o `detail` retornado — pode ser um problema real de formato de `components` (a Meta é estrita sobre o shape exato: `type` em maiúsculo, `example` obrigatório quando há variável) — ajuste e tente de novo, documentando o que precisou mudar.

- [ ] **Step 6: Confirmar via `sync` e via consulta direta ao banco**

Espere alguns minutos (aprovação pode levar de minutos a 24h), depois:

```bash
curl -s -X POST "https://api.dizpara.com/functions/v1/manage-whatsapp-templates" \
  -H "Authorization: Bearer <JWT_REAL>" -H "Content-Type: application/json" \
  -d '{"action":"sync","instance_id":"e18c0700-7e62-430d-ad36-6e98b527fe58"}'
```
Expected: `{"synced_count": N}` com N >= 1.

```sql
SELECT name, status, rejection_reason, meta_template_id, parameter_format FROM whatsapp_templates WHERE instance_id='e18c0700-7e62-430d-ad36-6e98b527fe58';
```
Expected: o template `teste_bloco_c` aparece com `status` refletindo o estado real na Meta (`pending`, `approved`, ou `rejected` com `rejection_reason` preenchido).

- [ ] **Step 7: Teste funcional ao vivo — janela de 24h bloqueando texto livre**

Escolha um lead de teste que **não tenha mandado mensagem pra instância Meta nas últimas 24h** (ou aguarde 24h após o teste do Bloco A com o lead "Victor", cujo `phone_digits` é `81987348633`). Tente disparar uma campanha de texto livre pra esse lead via a instância Meta e confirme:
```sql
SELECT status, error_kind, error_msg FROM campaign_recipients WHERE lead_id = '<lead_id do teste>' ORDER BY sent_at DESC LIMIT 1;
```
Expected: `status='falhou'`, `error_kind='outside_24h_window'`. Se não houver lead disponível fora da janela no momento do teste, documente essa limitação explicitamente (mesma situação já registrada no Bloco A pro teste de regressão do canal Evolution) — a cobertura de teste unitário de `isWithin24hWindow` (Task 4) já garante a lógica correta; este passo é só confirmação end-to-end quando possível.

- [ ] **Step 8: Atualizar o plano macro e a documentação**

Adicionar status header à seção "## Bloco C" em `~/.claude/plans/eventual-toasting-diffie.md` (mesmo padrão dos Blocos 0, A e B), documentando o que foi implementado e testado, incluindo qualquer ajuste feito no Step 5 (shape real de `components` que a Meta aceitou). Marcar todas as tasks deste plano como concluídas. Atualizar `docs/ARQUITETURA.md` se o pipeline de disparo documentado lá precisar mencionar a checagem de janela de 24h.

- [ ] **Step 9: Commit final**

```bash
git add -A
git commit -m "docs: marca Bloco C (templates + janela de 24h) como concluido

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Self-Review (feito antes de salvar)

**Cobertura da spec (macro plan C.1-C.3):**
- C.1 (parâmetros nomeados/posicionais) → Task 3 (`template-params.ts`) + Task 5 (uso em `sendViaMetaOfficial`).
- C.2 (backend de templates: CRUD + submissão + sincronização) → Task 2 (`metaGraphDelete`) + Task 7 (Edge Function completa).
- C.3 (janela de 24h) → Task 1 (índice), Task 4 (`isWithin24hWindow`), Task 6 (enforcement em `send-whatsapp`).

**Decisão de escopo explícita, não esquecimento:** vínculo campanha↔template (como uma campanha ESCOLHE usar um template) fica fora deste plano — é decisão de UI, Bloco F. `sendViaMetaOfficial` já sabe enviar template (Task 5) e `manage-whatsapp-templates` já sabe criar/submeter/sincronizar/excluir (Task 7); falta só quem CHAMA isso com a intenção de usar template numa campanha, que é trabalho de tela nova.

**Placeholders:** nenhum encontrado — todo código é completo. A única incerteza real e documentada como tal é o shape EXATO de `components` que a Graph API aceita na submissão (Task 9 Step 5 já prevê ajuste ao vivo, igual ao `account_update`/`phone_number_quality_update` do Bloco A).

**Consistência de tipos:** `MetaTemplateTextParameter` definido em `template-params.ts` (Task 3), reusado sem alteração em `provider.ts` (Task 5, import direto) e na resposta esperada de `manage-whatsapp-templates` (Task 7, via `components` armazenado como `jsonb` — mesma forma). `isWithin24hWindow(supabase, instanceId, phone)` definido na Task 4, chamado com os mesmos 3 argumentos na Task 6 nos 2 call-sites.
