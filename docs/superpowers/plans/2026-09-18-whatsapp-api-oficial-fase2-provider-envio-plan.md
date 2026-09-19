# WhatsApp API Oficial — Fase 2 (Camada de Provedor e Envio) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Uma instância `whatsapp_instances.provider = 'meta_official'` conectada (Fase 1) consegue enviar mensagem de verdade via `trigger-processor` (automações) e `flow-processor` (Flows), com erro classificado corretamente e guard anti-ban dispensado (não se aplica à API oficial).

**Architecture:** Ver `docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase2-provider-envio-design.md` (spec completa, com todo o levantamento de código real). Resumo: 3 arquivos novos em `_shared/whatsapp/` (`meta.ts` cliente HTTP, `meta-errors.ts` tradutor de erro, `provider.ts` dispatch de envio); extensão de `_shared/send-errors.ts`/`_shared/retry-policy.ts` com 3 kinds novos; bypass do guard anti-ban pra `meta_official`; branch novo nos 2 motores irmãos (`trigger-processor`, `flow-processor`) — Evolution continua 100% inalterada.

**Tech Stack:** Deno Edge Functions (Supabase self-hosted); TypeScript.

**Pré-requisito já em produção**: Fase 0 (migrations 515/516 — `whatsapp_instances.provider`/`waba_id`/`phone_number_id`/`meta_access_token` no Vault, RPC `get_meta_token(instance_id)` `service_role`-only) e Fase 1 (conexão via Embedded Signup, migrations 517/518, Edge Functions `meta-embedded-signup-callback`/`meta-token-refresh`).

**Fora de escopo desta fase** (ver spec, seção "Fora de escopo"): `send-whatsapp` (motor de Campanhas, Fase 2b separada), templates (Fase 4), webhook de entrada (Fase 3), `messaging_limit_tier` (populado só na Fase 3), frontend (Fase 6).

---

### Task 1: Estender `_shared/send-errors.ts` com os kinds de erro da Meta

**Files:**
- Modify: `supabase/functions/_shared/send-errors.ts:7-19` (union `WhatsAppErrorKind`), `:268-293` (`ERROR_KIND_LABEL`)

**Contexto:** Releia o arquivo real antes de editar — `WhatsAppErrorKind` tem 12 valores hoje, todos ligados a padrões textuais do Baileys/Evolution (nenhum bate com o JSON estruturado da Meta). `ERROR_KIND_LABEL` é um `Record<string, string>` só de rótulo pt-BR pra UI, sem lógica.

- [ ] **Step 1: Adicionar os 3 kinds novos ao union `WhatsAppErrorKind`**

Trocar o bloco (linhas 7-19) por:

```ts
export type WhatsAppErrorKind =
  | 'invalid_number'         // numero nao tem WhatsApp ou eh invalido
  | 'invalid_format'         // telefone com formato errado
  | 'instance_disconnected'  // instancia caiu / 401
  | 'instance_unauthorized'  // API key errada / 403
  | 'rate_limited'           // 429
  | 'server_error'           // 5xx
  | 'network'                // ECONNREFUSED, ENOTFOUND, fetch failed
  | 'send_timeout'           // AbortSignal.timeout() do nosso lado — NAO sabemos se chegou
  | 'interactive_degraded'   // interativa não pôde ser enviada e caiu pro texto equivalente (não é falha de entrega)
  | 'missing_phone'          // lead sem telefone
  | 'group_unavailable'      // grupo removeu o número ou deixou de existir — permanente, não adianta reenviar
  | 'outside_24h_window'     // API oficial da Meta: fora da janela de 24h, precisa de template aprovado
  | 'template_invalid'       // API oficial da Meta: template rejeitado, pausado ou com parâmetro inválido
  | 'billing_not_configured' // API oficial da Meta: cliente não configurou cartão na própria WABA
  | 'unknown'
```

- [ ] **Step 2: Adicionar os 3 rótulos novos em `ERROR_KIND_LABEL`**

Dentro do objeto (linhas 268-293), logo abaixo da linha `instance_unauthorized:  'Credencial do WhatsApp inválida',`, adicionar:

```ts
  outside_24h_window:     'Fora da janela de 24h (precisa de template)',
  template_invalid:       'Template rejeitado ou inválido',
  billing_not_configured: 'Pagamento não configurado na Meta',
```

- [ ] **Step 3: Verificar**

Rodar `deno check supabase/functions/_shared/send-errors.ts` — deve passar sem erro novo (comparar contra baseline via `git stash`/`git stash pop` se já houver erros pré-existentes no arquivo).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/send-errors.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): adiciona 3 WhatsAppErrorKind pra API oficial da Meta

outside_24h_window, template_invalid, billing_not_configured -- erros
estruturados da Meta Cloud API que nao existem no vocabulario textual do
Baileys/Evolution. Fase 2 (camada de provedor e envio) da integracao com
a API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Estender `_shared/retry-policy.ts` com os kinds novos como permanentes

**Files:**
- Modify: `supabase/functions/_shared/retry-policy.ts:2-16` (`PERMANENT_ERRORS`)
- Modify: `supabase/functions/_shared/retry-policy.test.ts`

**Contexto:** Depende da Task 1 (os 3 kinds precisam existir em `WhatsAppErrorKind` primeiro, embora `PERMANENT_ERRORS`/`TRANSIENT_ERRORS` sejam `Set<string>` sem tipagem estrita — a dependência é semântica, não de compilação). Todos os 3 kinds novos são permanentes: nenhum se resolve sozinho com um retry automático (precisa de template, de correção de template, ou do cliente configurar cartão na Meta).

- [ ] **Step 1: Escrever o teste primeiro**

Adicionar ao final de `supabase/functions/_shared/retry-policy.test.ts` (depois do último `Deno.test` existente, antes do fim do arquivo):

```ts
Deno.test('isRetryEligible - erros permanentes da API oficial do WhatsApp NUNCA são elegíveis a retry', () => {
  assertEquals(isRetryEligible('outside_24h_window', 0), false)
  assertEquals(isRetryEligible('template_invalid', 0), false)
  assertEquals(isRetryEligible('billing_not_configured', 0), false)
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/retry-policy.test.ts
```

Esperado: FAIL (os 3 kinds ainda não estão em `PERMANENT_ERRORS`, `isTransientError` não os reconhece como transientes nem permanentes — na verdade `isRetryEligible` hoje retornaria `false` de qualquer forma porque `TRANSIENT_ERRORS` não os contém, então **este teste específico pode passar até sem a mudança** — o objetivo real é travar a intenção explicitamente, não pegar um bug. Prosseguir mesmo se passar de primeira, mas conferir visualmente que `PERMANENT_ERRORS` realmente não contém os 3 kinds antes do Step 3, pra ter certeza que o teste está testando algo real.)

- [ ] **Step 3: Adicionar os 3 kinds em `PERMANENT_ERRORS`**

Trocar o bloco (linhas 2-16) por:

```ts
// Erros permanentes: não fazer retry — problema no destinatário, não na infra
const PERMANENT_ERRORS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'outside_24h_window',
  'template_invalid',
  'billing_not_configured',
])
```

- [ ] **Step 4: Rodar o teste de novo e confirmar que passa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/retry-policy.test.ts
```

Esperado: PASS, todos os testes do arquivo (não só o novo).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/retry-policy.ts supabase/functions/_shared/retry-policy.test.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): marca erros da API oficial da Meta como permanentes

outside_24h_window/template_invalid/billing_not_configured entram em
PERMANENT_ERRORS -- nenhum se resolve com retry automatico (exige
template, correcao de template, ou configuracao de pagamento na Meta).
Fase 2 da integracao com a API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Criar `_shared/whatsapp/meta.ts` (cliente HTTP da Graph API)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/meta.ts`

**Contexto:** Cliente HTTP fino, mesmo espírito do `evoFetch` (`_shared/evolution.ts:150-175`): timeout, contrato de erro cru (nunca perde informação — quem decide o que fazer com o erro é o chamador). **Sem guard de SSRF** — diferente do `evolution_url` (que é por-instância, vem de input, e por isso passa por `assertEvoHost`), `GRAPH_BASE` aqui é uma constante fixa (`graph.facebook.com`), nunca derivada de dado de usuário.

- [ ] **Step 1: Criar o diretório e o arquivo**

```ts
// supabase/functions/_shared/whatsapp/meta.ts
//
// Cliente HTTP fino pra Graph API da Meta -- mesmo espírito do evoFetch
// (_shared/evolution.ts): timeout, contrato de erro cru (rawBody nunca
// perde informação, quem decide o que fazer é o chamador via
// classifyMetaError). Sem guard de SSRF: GRAPH_BASE é constante fixa,
// nunca derivada de input de usuário (diferente de evolution_url,
// que é por-instância e por isso passa por assertEvoHost).

const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`
const FETCH_TIMEOUT_MS = 15_000

export interface MetaGraphResult {
  ok: boolean
  status: number
  rawBody: string
}

export async function metaGraphPost(path: string, accessToken: string, body: unknown): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}
```

- [ ] **Step 2: Verificar**

```bash
deno check supabase/functions/_shared/whatsapp/meta.ts
```

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/_shared/whatsapp/meta.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): cliente HTTP fino pra Graph API da Meta

metaGraphPost() -- mesmo contrato de erro cru do evoFetch existente,
sem guard de SSRF (dominio fixo, nunca vem de input). Fase 2 da
integracao com a API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Criar `_shared/whatsapp/meta-errors.ts` (tradutor de erro)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/meta-errors.ts`
- Create: `supabase/functions/_shared/whatsapp/meta-errors.test.ts`

**Contexto:** Depende da Task 1 (`WhatsAppErrorKind` precisa ter os 3 kinds novos). A Meta retorna erro em JSON estruturado (`{"error":{"code":...}}`), completamente diferente do padrão textual do Baileys — esta função faz o mapeamento código→kind da tabela da spec.

- [ ] **Step 1: Escrever o teste primeiro**

```ts
// supabase/functions/_shared/whatsapp/meta-errors.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { classifyMetaError } from './meta-errors.ts'

Deno.test('classifyMetaError - mapeia cada código de erro real da Meta pro kind certo', () => {
  const errorJson = (code: number) => JSON.stringify({ error: { code } })
  assertEquals(classifyMetaError(errorJson(131047)), 'outside_24h_window')
  assertEquals(classifyMetaError(errorJson(131026)), 'invalid_number')
  assertEquals(classifyMetaError(errorJson(133010)), 'instance_disconnected')
  assertEquals(classifyMetaError(errorJson(130429)), 'rate_limited')
  assertEquals(classifyMetaError(errorJson(131048)), 'rate_limited')
  assertEquals(classifyMetaError(errorJson(190)), 'instance_unauthorized')
  assertEquals(classifyMetaError(errorJson(132000)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132001)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132005)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132012)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(131042)), 'billing_not_configured')
})

Deno.test('classifyMetaError - código desconhecido cai em unknown', () => {
  assertEquals(classifyMetaError(JSON.stringify({ error: { code: 999999 } })), 'unknown')
})

Deno.test('classifyMetaError - JSON inválido cai em unknown sem lançar', () => {
  assertEquals(classifyMetaError('não é json'), 'unknown')
})
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/meta-errors.test.ts
```

Esperado: FAIL (`meta-errors.ts` ainda não existe — erro de módulo não encontrado).

- [ ] **Step 3: Implementar `meta-errors.ts`**

```ts
// supabase/functions/_shared/whatsapp/meta-errors.ts
//
// Traduz o erro estruturado (JSON) da Graph API da Meta pro mesmo
// WhatsAppErrorKind usado pelo caminho Evolution -- ver tabela completa em
// docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase2-provider-envio-design.md,
// seção "meta-errors.ts". Formato de erro real da Meta:
// {"error":{"message":...,"type":...,"code":...,"error_subcode":...,"fbtrace_id":...}}
// -- completamente diferente dos padrões textuais que classifyWhatsAppError
// (_shared/send-errors.ts) casa pro Baileys/Evolution.

import type { WhatsAppErrorKind } from '../send-errors.ts'

interface MetaErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
}

export function classifyMetaError(rawBody: string): WhatsAppErrorKind {
  let code: number | undefined
  try {
    code = (JSON.parse(rawBody) as MetaErrorBody).error?.code
  } catch {
    return 'unknown'
  }
  switch (code) {
    case 131047: return 'outside_24h_window'
    case 131026: return 'invalid_number'
    case 133010: return 'instance_disconnected'
    case 130429:
    case 131048: return 'rate_limited'
    case 190: return 'instance_unauthorized'
    case 132000:
    case 132001:
    case 132005:
    case 132012: return 'template_invalid'
    case 131042: return 'billing_not_configured'
    default: return 'unknown'
  }
}
```

- [ ] **Step 4: Rodar de novo e confirmar que passa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/meta-errors.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/whatsapp/meta-errors.ts supabase/functions/_shared/whatsapp/meta-errors.test.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): classifyMetaError -- traduz erro JSON da Meta pro kind

Mapeia os codigos numericos reais da Graph API (131047, 131026, 133010,
130429/131048, 190, 132000/132001/132005/132012, 131042) pro mesmo
WhatsAppErrorKind ja usado no caminho Evolution. Fase 2 da integracao
com a API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Criar `_shared/whatsapp/provider.ts` (dispatch de envio)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/provider.ts`

**Contexto:** Depende das Tasks 3 (`meta.ts`) e 4 indiretamente (não importa `meta-errors.ts` diretamente — quem classifica o erro é o CHAMADOR, ou seja, os motores nas Tasks 7/8, não esta função). Único ponto de entrada que os motores chamam pro caminho `meta_official`. Interface pequena de propósito (YAGNI) — só cobre texto/mídia simples, o que os 2 motores precisam hoje.

- [ ] **Step 1: Criar o arquivo**

```ts
// supabase/functions/_shared/whatsapp/provider.ts
//
// Camada de despacho pro envio via API oficial do WhatsApp (Meta Cloud API).
// Chamado pelos motores de automação (trigger-processor, flow-processor)
// quando whatsapp_instances.provider === 'meta_official' -- o caminho
// Evolution existente continua 100% inalterado nos dois motores.
//
// Fora de escopo (YAGNI): esta interface só cobre o que trigger-processor e
// flow-processor precisam hoje (texto + mídia simples). send-whatsapp (motor
// de Campanhas) é uma Fase 2b separada, com maior risco -- ver
// docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase2-provider-envio-design.md.

import { metaGraphPost } from './meta.ts'

export interface MetaSendParams {
  instanceId: string
  phoneNumberId: string
  to: string // telefone E.164, sem formatação (ex.: "5581999999999")
  text?: string
  mediaUrl?: string
  mediaType?: 'image' | 'video' | 'document' | 'audio'
}

export interface MetaSendResult {
  ok: boolean
  status: number
  rawError?: string // corpo cru do erro da Meta -- mesmo contrato do evoFetch (_shared/evolution.ts)
  waMessageId?: string // wamid, pra correlacionar recibos no webhook (Fase 3)
}

// deno-lint-ignore no-explicit-any
export async function sendViaMetaOfficial(supabase: any, params: MetaSendParams): Promise<MetaSendResult> {
  const { data: accessToken } = await supabase.rpc('get_meta_token', { p_instance_id: params.instanceId })
  if (!accessToken) {
    return { ok: false, status: 0, rawError: 'Token de acesso da Meta não encontrado para esta instância' }
  }

  const body: Record<string, unknown> = { messaging_product: 'whatsapp', to: params.to }
  if (params.mediaUrl && params.mediaType) {
    body.type = params.mediaType
    body[params.mediaType] = { link: params.mediaUrl }
  } else {
    body.type = 'text'
    body.text = { body: params.text ?? '' }
  }

  const res = await metaGraphPost(`/${encodeURIComponent(params.phoneNumberId)}/messages`, accessToken as string, body)
  if (!res.ok) {
    return { ok: false, status: res.status, rawError: res.rawBody }
  }

  let waMessageId: string | undefined
  try {
    const parsed = JSON.parse(res.rawBody) as { messages?: Array<{ id?: string }> }
    waMessageId = parsed.messages?.[0]?.id
  } catch {
    // corpo de sucesso sem JSON parseável -- inesperado, mas não é falha de envio
  }

  return { ok: true, status: res.status, waMessageId }
}
```

- [ ] **Step 2: Verificar**

```bash
deno check supabase/functions/_shared/whatsapp/provider.ts
```

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/_shared/whatsapp/provider.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): sendViaMetaOfficial -- dispatch de envio via API oficial

Unico ponto de entrada que trigger-processor/flow-processor vao chamar
pro caminho meta_official. Busca token via get_meta_token() (Vault,
service_role-only), monta payload de texto/midia e envia via
metaGraphPost(). Fase 2 da integracao com a API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Bypass do guard anti-ban pra `meta_official`

**Files:**
- Modify: `supabase/functions/_shared/whatsapp-send-guard.ts:33-57`

**Contexto:** Releia o arquivo real antes de editar. `WhatsAppGuardInstance` (linhas 33-37) hoje não tem campo `provider`. O bypass de Modo Livre já existe (linhas 56-57: `if (unrestricted) return { blocked: false }`) — este bypass novo é análogo, mas checado ANTES até desse, porque não depende de `risk_profile` (aquecimento de chip é um conceito que simplesmente não existe na API oficial — ver spec, seção "Guard anti-ban").

- [ ] **Step 1: Adicionar `provider` à interface `WhatsAppGuardInstance`**

Trocar (linhas 33-37):

```ts
export interface WhatsAppGuardInstance {
  id: string
  connected_at: string | null
  risk_profile: string | null
}
```

por:

```ts
export interface WhatsAppGuardInstance {
  id: string
  connected_at: string | null
  risk_profile: string | null
  provider?: string | null
}
```

- [ ] **Step 2: Adicionar o bypass no início do corpo da função**

Logo após a assinatura (linha 54, `): Promise<WhatsAppGuardResult> {`), antes da linha `const riskProfile: RiskProfile = ...`, adicionar:

```ts
  // API oficial da Meta não tem conceito de aquecimento de chip/WhatsApp Web
  // (esse risco é exclusivo do transporte via Baileys/Evolution) -- bypass
  // total, não uma checagem por messaging_limit_tier (campo ainda não
  // populado por nenhum código, ver spec da Fase 2, seção "Guard anti-ban").
  if (instance.provider === 'meta_official') return { blocked: false }

```

- [ ] **Step 3: Verificar**

```bash
deno check supabase/functions/_shared/whatsapp-send-guard.ts
```

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/whatsapp-send-guard.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): bypass do guard anti-ban pra instancia meta_official

Aquecimento de chip, piso de madrugada e freio de saude sao conceitos
exclusivos do transporte Evolution/Baileys -- API oficial da Meta tem
seu proprio sistema de rate-limit, tratado reativamente via
classifyMetaError -> rate_limited -> retry-policy existente. Fase 2 da
integracao com a API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

**Achados da revisão de segurança da Task 6 (pós-implementação, fechados em commit separado):**
1. `provider` não tinha a mesma proteção de coluna que `meta_token_vault_id` ganhou na migration 515 — ver migration 519 (`REVOKE UPDATE (provider) ... FROM authenticated`), aplicação em produção documentada no Step 2 da Task 9.
2. `whatsapp-send-guard.ts` nunca tinha teste — `supabase/functions/_shared/whatsapp-send-guard.test.ts` criado cobrindo o bypass `meta_official` (retorna cedo sem chamar RPC) e confirmando que `evolution`/`undefined`/`null` caem no fluxo normal.

---

### Task 7: Branch `meta_official` em `trigger-processor/index.ts`

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts` (imports no topo; função `actionSendWhatsApp`, linhas 737-911)

**Contexto:** Depende das Tasks 5 e 6. Releia `actionSendWhatsApp` real antes de editar — o número de linha pode ter mudado desde que este plano foi escrito. A ideia central: o branch novo entra **depois** do guard anti-ban (que já é seguro pra `meta_official` graças à Task 6) e **antes** de qualquer código específico de Evolution (`assertEvoHost`, `get_evolution_key`, monte de `fetch` pra `/message/send*`) — zero dessas chamadas deve rodar pra uma instância oficial.

- [ ] **Step 1: Adicionar os imports novos no topo do arquivo**

Logo abaixo de `import { logTransactionalSend } from '../_shared/log-transactional-send.ts'` (linha 13), adicionar:

```ts
import { sendViaMetaOfficial } from '../_shared/whatsapp/provider.ts'
import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'
```

- [ ] **Step 2: Substituir a função `actionSendWhatsApp` inteira**

Releia o arquivo real primeiro pra confirmar que o texto abaixo ainda bate linha por linha com o que existe hoje (o `old_string` do Edit precisa ser cópia exata do arquivo real, não deste plano). Trocar a função inteira (do `async function actionSendWhatsApp(` até o `}` de fechamento, ~linhas 737-911) por:

```ts
async function actionSendWhatsApp(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  message_body?: string,
) {
  const payload = trigger.action_payload as {
    instance_id?: string
    message?: string
    target?: 'lead' | 'group'
    group_jid?: string
    media_url?: string
    media_type?: 'image' | 'video' | 'document' | ''
    mention_all?: string // 'true' | 'false' — payload de Automações simples é sempre string
  }

  const target = payload.target === 'group' ? 'group' : 'lead'

  // Guards de destino lead (telefone/opt-out) não fazem sentido para grupo —
  // mesmo precedente já usado em campanhas (campaign_recipients.recipient_type='wa_group').
  if (target === 'lead') {
    if (!lead.phone) return
    // Fase 23 (tabela de proteções): send-whatsapp e flow-processor bloqueiam
    // lead 'descartado' antes de enviar; trigger-processor era o único que não.
    if (lead.status === 'descartado') return
    // Mesmo cache de 30 dias usado em send-whatsapp (2222) — número já confirmado
    // inválido no WhatsApp não deve ser martelado de novo por um gatilho.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    if (lead.whatsapp_valid === false && lead.whatsapp_validated_at && lead.whatsapp_validated_at > thirtyDaysAgo) return
    // pode_contatar() é a fonte única pra opt-out + pausa de contato (Fase 7.2) —
    // nunca reimplementar a regra aqui, senão volta a divergir como o filtro
    // de export que já mordeu este projeto uma vez.
    const { data: podeContatarWa } = await supabase.rpc('pode_contatar', { p_lead_id: lead.id, p_canal: 'whatsapp' })
    if (podeContatarWa === false) return
  }

  const template = payload.message ?? ''
  const message = interpolateVars(
    template.replace(/\{mensagem\}/gi, escapeReplacement(message_body ?? '')),
    lead,
  )

  const { data: instance } = await supabase
    .from('whatsapp_instances')
    .select('id, evolution_url, instance_name, status, connected_at, risk_profile, provider, phone_number_id')
    .eq('id', payload.instance_id)
    .eq('org_id', trigger.org_id)
    .single()

  if (!instance) return
  const inst = instance as {
    id: string; evolution_url: string | null; instance_name: string | null; status: string | null
    connected_at: string | null; risk_profile: string | null
    provider: string | null; phone_number_id: string | null
  }
  // Fase 23 (tabela de proteções): send-whatsapp aborta se o chip não estiver
  // 'connected'; trigger-processor martelava a Evolution mesmo com o chip caído.
  if (inst.status !== 'connected') {
    console.warn(`[actionSendWhatsApp] instância ${inst.id} não está conectada (status=${inst.status}) — mensagem não enviada`)
    return
  }
  // Fase 23.3: mesmo aquecimento/freio de saúde/piso de madrugada que uma
  // campanha já respeita no mesmo chip -- pulado inteiramente pra
  // provider='meta_official' (ver _shared/whatsapp-send-guard.ts).
  const guardResult = await checkWhatsAppSendGuard(supabase, inst, trigger.org_id)
  if (guardResult.blocked) {
    console.warn(`[actionSendWhatsApp] bloqueado por anti-ban (${guardResult.reason}) — instância ${inst.id}`)
    return
  }

  // WhatsApp API Oficial (Fase 2): grupos nunca existiram na plataforma da
  // Meta -- bloqueia ANTES de qualquer chamada de rede, nunca cai no caminho
  // Evolution abaixo.
  if (inst.provider === 'meta_official') {
    if (target === 'group') {
      console.error(`[actionSendWhatsApp] instância ${inst.id} é da API oficial da Meta — grupos não são suportados`)
      await logTransactionalSend(supabase, {
        channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: payload.group_jid ?? null,
        status: 'failed', errorMessage: 'API oficial não suporta envio para grupos',
        metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
      })
      return
    }
    const number = lead.phone!.replace(/\D/g, '')
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: inst.id,
      phoneNumberId: inst.phone_number_id ?? '',
      to: number,
      text: message,
      mediaUrl: payload.media_url,
      mediaType: payload.media_type || undefined,
    })
    if (!result.ok) {
      const kind = classifyMetaError(result.rawError ?? '')
      console.error(`[actionSendWhatsApp] Meta API retornou ${result.status} (kind=${kind}):`, result.rawError)
      await logTransactionalSend(supabase, {
        channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
        status: 'failed', errorMessage: `Meta API error: ${result.status}`,
        metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: kind },
      })
      throw new Error(`Meta API error: ${result.status}`)
    }
    await logTransactionalSend(supabase, {
      channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
      status: 'sent', metadata: { trigger_id: trigger.id, trigger_name: trigger.name, wa_message_id: result.waMessageId },
    })
    return
  }

  let number: string
  if (target === 'group') {
    const groupJid = String(payload.group_jid ?? '').trim()
    if (!groupJid) return
    // Ownership check — o grupo precisa pertencer a este org e a esta instância.
    const { data: group } = await supabase
      .from('whatsapp_groups')
      .select('group_jid')
      .eq('group_jid', groupJid)
      .eq('org_id', trigger.org_id)
      .eq('instance_id', inst.id)
      .maybeSingle()
    if (!group) {
      console.error(`[actionSendWhatsApp] Grupo ${groupJid} não encontrado para org/instância — mensagem não enviada`)
      return
    }
    number = groupJid
  } else {
    number = lead.phone!.replace(/\D/g, '')
  }

  const { data: vaultEvoKey } = await supabase.rpc('get_evolution_key', { p_instance_id: inst.id })

  let evoUrl: string
  try {
    evoUrl = assertEvoHost(inst.evolution_url || EVOLUTION_API_URL, EVO_URL_HOSTNAME)
  } catch (e) {
    await logError(supabase, { functionName: 'trigger-processor', error: e, orgId: trigger.org_id })
    console.error(`[actionSendWhatsApp] evolution_url inválida para instância ${inst.id}:`, e)
    return
  }
  const apiKey = (vaultEvoKey as string | null) || EVO_KEY
  if (!apiKey) {
    console.error(`[actionSendWhatsApp] API key não encontrada para instância ${inst.id} — mensagem não enviada`)
    return
  }

  const mentionsEveryOne = target === 'group' && payload.mention_all === 'true'
  const mediaUrl = payload.media_url?.trim() || ''
  const mediaType = payload.media_type || ''

  let res: Response
  if (mediaUrl && mediaType) {
    const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
    const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
    const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
    const mediaPayload: Record<string, unknown> = {
      number, mediatype: mediaType, media: mediaUrl,
      delay: composingDelayMs(message),
    }
    if (mediaType === 'document') {
      mediaPayload.fileName = fileName
      mediaPayload.mimetype = mimetype
      if (message.trim()) mediaPayload.caption = message
    } else {
      mediaPayload.caption = message
    }
    if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
    // Fase 2.3 (CRÍTICO): instance_name é texto livre sem validação de
    // caracteres no servidor — encodeURIComponent fecha o path traversal.
    res = await fetch(`${evoUrl}/message/sendMedia/${encodeURIComponent(inst.instance_name ?? '')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify(mediaPayload),
      signal: AbortSignal.timeout(25_000),
    })
  } else {
    res = await fetch(`${evoUrl}/message/sendText/${encodeURIComponent(inst.instance_name ?? '')}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
      },
      body: JSON.stringify({
        number, text: message,
        delay: composingDelayMs(message), linkPreview: true,
        ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    })
  }

  if (!res.ok) {
    const body = await res.text()
    console.error(`[trigger-processor] Evolution API retornou ${res.status}:`, body)
    await logTransactionalSend(supabase, {
      channel: 'whatsapp',
      sendType: 'trigger_action',
      orgId: trigger.org_id,
      recipient: number,
      status: 'failed',
      errorMessage: `Evolution API error: ${res.status}`,
      metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
    })
    throw new Error(`Evolution API error: ${res.status}`)
  }

  await logTransactionalSend(supabase, {
    channel: 'whatsapp',
    sendType: 'trigger_action',
    orgId: trigger.org_id,
    recipient: number,
    status: 'sent',
    metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
  })
}
```

**Diferenças em relação ao original**: (1) SELECT ganhou `provider, phone_number_id`; (2) o cast de `inst` ganhou os 2 campos novos; (3) bloco novo inteiro logo após o guard, antes de `let number: string`. Todo o resto é cópia idêntica — se o diff mostrar qualquer outra linha mudada, algo divergiu do arquivo real e precisa ser investigado antes de prosseguir.

- [ ] **Step 3: Verificar**

```bash
git stash && deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | grep -c error > /tmp/baseline_count.txt && git stash pop
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | grep -c error
```

Comparar a segunda contagem contra `/tmp/baseline_count.txt` — não deve haver erro NOVO (baseline pode já ter erros pré-existentes de tipagem de cliente Supabase, isso é esperado neste projeto).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): trigger-processor envia via API oficial da Meta

actionSendWhatsApp() ganha branch para provider='meta_official' --
bloqueia grupo (nao suportado), senao despacha via sendViaMetaOfficial().
Caminho Evolution existente 100% inalterado. Fase 2 da integracao com a
API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: Branch `meta_official` em `flow-processor/index.ts`

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts` (imports no topo; branch `resource === 'whatsapp'` dentro de `executeActionNode`, linhas 924-1059)

**Contexto:** Depende das Tasks 5 e 6, espelha a Task 7 (regra dos motores irmãos do CLAUDE.md — os dois devem ser corrigidos juntos, no mesmo commit lógico desta fase, mesmo que sejam commits git separados por task). Releia o arquivo real antes de editar — números de linha podem ter mudado. Diferenças a preservar em relação ao trigger-processor: (1) lança `throw` em vez de `return` silencioso quando a instância não é encontrada; (2) tem suporte a dry-run via `shouldSkipRealEffect('whatsapp', !dryRun)` — o branch novo também precisa respeitar isso.

- [ ] **Step 1: Adicionar os imports novos no topo do arquivo**

Logo abaixo de `import { logTransactionalSend } from '../_shared/log-transactional-send.ts'`, adicionar:

```ts
import { sendViaMetaOfficial } from '../_shared/whatsapp/provider.ts'
import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'
```

- [ ] **Step 2: Substituir o branch `else if (resource === 'whatsapp') { ... }` inteiro**

Releia o arquivo real primeiro. Trocar o bloco inteiro (de `} else if (resource === 'whatsapp') {` até o `}` que fecha esse branch, logo antes de `} else if (resource === 'email') {`, ~linhas 924-1059) por:

```ts
    } else if (resource === 'whatsapp') {
      const message = resolveTokens(String(payload.message ?? ''), lead, nodes, nodesLog)
      nodeInput = sanitizeIO({ ...contextSnapshot, interpolated_message: message }) as Record<string, unknown>
      const instanceId = String(payload.instance_id ?? '')
      const target = payload.target === 'group' ? 'group' : 'lead'
      const groupJid = String(payload.group_jid ?? '').trim()
      const hasDestination = target === 'group' ? !!groupJid : !!lead.phone
      const mentionsEveryOne = target === 'group' && payload.mention_all === true
      const mediaUrl = String(payload.media_url ?? '').trim()
      const mediaType = String(payload.media_type ?? '') as 'image' | 'video' | 'document' | ''

      // Guards de opt-out/pausa/descarte só fazem sentido pra destino lead — mesmo
      // precedente já usado em campanhas e trigger-processor. pode_contatar() é a
      // fonte única (Fase 7.2) — nunca reimplementar a regra aqui, senão volta a
      // divergir como o filtro de export que já mordeu este projeto uma vez.
      if (target === 'lead' && hasDestination) {
        if (lead.status === 'descartado') {
          nodesLog.push({ node_id: node.id, type: 'action', status: 'skipped', duration_ms: Date.now() - nodeStart, input: sanitizeIO(contextSnapshot), output: { reason: 'lead descartado' } })
          return
        }
        // Fase 23 (tabela de proteções): mesmo cache de 30 dias usado em
        // send-whatsapp — número já confirmado inválido não deve ser martelado.
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
        if (lead.whatsapp_valid === false && lead.whatsapp_validated_at && lead.whatsapp_validated_at > thirtyDaysAgo) {
          nodesLog.push({ node_id: node.id, type: 'action', status: 'skipped', duration_ms: Date.now() - nodeStart, input: sanitizeIO(contextSnapshot), output: { reason: 'número inválido no WhatsApp (cache 30d)' } })
          return
        }
        const { data: podeContatarWa } = await supabase.rpc('pode_contatar', { p_lead_id: lead.id, p_canal: 'whatsapp' })
        if (podeContatarWa === false) {
          nodesLog.push({ node_id: node.id, type: 'action', status: 'skipped', duration_ms: Date.now() - nodeStart, input: sanitizeIO(contextSnapshot), output: { reason: 'lead descadastrado ou com envio pausado' } })
          return
        }
      }

      if (message && instanceId && hasDestination) {
        // BUG-9 FIX: verificar org_id para evitar uso cross-org de instâncias WhatsApp
        const { data: instance } = await supabase
          .from('whatsapp_instances')
          .select('instance_name, evolution_url, status, connected_at, risk_profile, provider, phone_number_id')
          .eq('id', instanceId)
          .eq('org_id', orgId)
          .single()

        if (!instance) throw new Error(`Instância WhatsApp ${instanceId} não encontrada para este org`)

        // Fase 23 (tabela de proteções): send-whatsapp aborta se o chip não
        // estiver 'connected'; flow-processor martelava a Evolution mesmo caído.
        if (instance.status !== 'connected') {
          nodesLog.push({ node_id: node.id, type: 'action', status: 'skipped', duration_ms: Date.now() - nodeStart, input: sanitizeIO(contextSnapshot), output: { reason: `instância não conectada (status=${instance.status})` } })
          return
        }
        // Fase 23.3: mesmo aquecimento/freio de saúde/piso de madrugada que
        // uma campanha já respeita no mesmo chip -- pulado inteiramente pra
        // provider='meta_official' (ver _shared/whatsapp-send-guard.ts).
        const guardResult = await checkWhatsAppSendGuard(supabase, { id: instanceId, connected_at: instance.connected_at, risk_profile: instance.risk_profile, provider: instance.provider }, orgId)
        if (guardResult.blocked) {
          nodesLog.push({ node_id: node.id, type: 'action', status: 'skipped', duration_ms: Date.now() - nodeStart, input: sanitizeIO(contextSnapshot), output: { reason: `bloqueado por anti-ban (${guardResult.reason})` } })
          return
        }

        // WhatsApp API Oficial (Fase 2): grupos nunca existiram na plataforma
        // da Meta -- bloqueia ANTES de qualquer chamada de rede, nunca cai no
        // caminho Evolution abaixo.
        if (instance.provider === 'meta_official') {
          if (target === 'group') {
            nodesLog.push({ node_id: node.id, type: 'action', status: 'error', duration_ms: Date.now() - nodeStart, input: sanitizeIO(contextSnapshot), output: { reason: 'API oficial não suporta envio para grupos' } })
            throw new Error('API oficial do WhatsApp não suporta envio para grupos')
          }
          const number = lead.phone!.replace(/\D/g, '')
          if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
            try {
              const result = await sendViaMetaOfficial(supabase, {
                instanceId,
                phoneNumberId: instance.phone_number_id ?? '',
                to: number,
                text: message,
                mediaUrl: mediaUrl || undefined,
                mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
              })
              if (!result.ok) {
                const kind = classifyMetaError(result.rawError ?? '')
                throw new Error(`Meta API error: ${result.status} (${kind})`)
              }
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'sent',
                metadata: { flow_id: flowId, node_id: node.id, wa_message_id: result.waMessageId },
              })
            } catch (sendErr) {
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'failed',
                errorMessage: sendErr instanceof Error ? sendErr.message : String(sendErr),
                metadata: { flow_id: flowId, node_id: node.id },
              })
              throw sendErr
            }
          }
          return
        }

        const instanceName = instance.instance_name ?? instanceId
        const evoUrl = assertEvoHost(instance.evolution_url || EVOLUTION_API_URL, EVO_URL_HOSTNAME)

        let number: string
        if (target === 'group') {
          const { data: group } = await supabase
            .from('whatsapp_groups')
            .select('group_jid')
            .eq('group_jid', groupJid)
            .eq('org_id', orgId)
            .eq('instance_id', instanceId)
            .maybeSingle()
          if (!group) throw new Error(`Grupo de WhatsApp ${groupJid} não encontrado para este org/instância`)
          number = groupJid
        } else {
          number = lead.phone!.replace(/\D/g, '')
        }

        const { data: vaultKey } = await supabase.rpc('get_evolution_key', { p_instance_id: instanceId })
        const apiKey = (vaultKey as string | null) || EVO_KEY

        if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
          try {
            if (mediaUrl && mediaType) {
              const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
              const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
              const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
              const mediaPayload: Record<string, unknown> = {
                number, mediatype: mediaType, media: mediaUrl,
                delay: composingDelayMs(message),
              }
              if (mediaType === 'document') {
                mediaPayload.fileName = fileName
                mediaPayload.mimetype = mimetype
                if (message.trim()) mediaPayload.caption = message
              } else {
                mediaPayload.caption = message
              }
              if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
              // Fase 23.2 (ALTO): sem checar res.ok e sem timeout, um chip caído
              // fazia o nó terminar 'success' com a mensagem nunca enviada, e uma
              // Evolution pendurada travava o run em 'running' para sempre.
              const resMedia = await fetch(`${evoUrl}/message/sendMedia/${instanceName}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                body: JSON.stringify(mediaPayload),
                signal: AbortSignal.timeout(25_000),
              })
              if (!resMedia.ok) throw new Error(`Evolution API error: ${resMedia.status}`)
            } else {
              const resText = await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                body: JSON.stringify({
                  number, text: message,
                  delay: composingDelayMs(message),
                  ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
                }),
                signal: AbortSignal.timeout(15_000),
              })
              if (!resText.ok) throw new Error(`Evolution API error: ${resText.status}`)
            }
            await logTransactionalSend(supabase, {
              channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'sent',
              metadata: { flow_id: flowId, node_id: node.id },
            })
          } catch (sendErr) {
            await logTransactionalSend(supabase, {
              channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'failed',
              errorMessage: sendErr instanceof Error ? sendErr.message : String(sendErr),
              metadata: { flow_id: flowId, node_id: node.id },
            })
            throw sendErr
          }
        }
      }
    } else if (resource === 'email') {
```

**Diferenças em relação ao original**: (1) `mentionsEveryOne`/`mediaUrl`/`mediaType` foram movidos pra logo depois de `hasDestination` (antes eram declarados só depois da resolução de `number`, na linha ~1001) — precisam existir mais cedo porque o branch `meta_official` novo também os usa, ANTES do ponto onde estavam originalmente; (2) SELECT ganhou `provider, phone_number_id`; (3) chamada de `checkWhatsAppSendGuard` ganhou `provider: instance.provider` no objeto; (4) bloco novo inteiro logo após o guard, antes de `const instanceName = ...`. Todo o resto (incluindo a ordem exata do código Evolution que segue) é cópia idêntica.

- [ ] **Step 3: Verificar**

```bash
git stash && deno check --config supabase/functions/deno.json supabase/functions/flow-processor/index.ts 2>&1 | grep -c error > /tmp/baseline_count2.txt && git stash pop
deno check --config supabase/functions/deno.json supabase/functions/flow-processor/index.ts 2>&1 | grep -c error
```

Comparar contra `/tmp/baseline_count2.txt` — sem erro novo.

- [ ] **Step 4: Rodar a suíte completa de testes Deno**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```

Confirmar que a contagem de testes passando é a mesma de antes + os novos desta fase (Tasks 2 e 4) — nenhum teste existente pode quebrar.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): flow-processor envia via API oficial da Meta

Mesmo branch da Task 7 (trigger-processor), adaptado ao formato de
executeActionNode -- respeita dry-run (shouldSkipRealEffect) e o padrao
de throw (em vez de return silencioso) ja usado neste motor. Caminho
Evolution existente 100% inalterado. Fase 2 da integracao com a API
oficial do WhatsApp -- motores irmaos corrigidos juntos (regra do
CLAUDE.md).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: Aplicação em produção

**Files:** nenhum arquivo novo — deploy dos 3 arquivos novos de `_shared/whatsapp/`, dos 3 arquivos modificados de `_shared/` (`send-errors.ts`, `retry-policy.ts`, `whatsapp-send-guard.ts`), e dos 2 Edge Functions modificados (`trigger-processor`, `flow-processor`).

- [ ] **Step 1: Travar e pedir confirmação explícita do usuário**

Antes de qualquer ação real em produção, perguntar ao usuário nesta conversa e aguardar confirmação explícita. Não prosseguir por conta própria.

- [ ] **Step 2: Aplicar a migration 519 (achado "Menor" da revisão de segurança da Task 6)**

`supabase/migrations/519_whatsapp_instances_protect_provider_column.sql` — `REVOKE UPDATE (provider) ON public.whatsapp_instances FROM authenticated`. Defesa em profundidade: mesma lógica já aplicada a `meta_token_vault_id` na migration 515, agora também na própria coluna `provider` — sem isso, um admin/owner da própria org poderia em teoria setar `provider='meta_official'` via PATCH direto no PostgREST numa instância Evolution real sua (pior caso analisado: "auto-DoS", a instância fica sem token real e o envio falha — não é abuso do bypass anti-ban da Task 6, porque a Meta ainda rejeitaria qualquer chamada real sem token/phone_number_id válidos). Migration já criada e com SQL revisado, mas **ainda não aplicada em produção** — dry-run obrigatório em transação (`BEGIN;` ... `ROLLBACK;`) via SSH antes do `COMMIT` real, seguindo o runbook padrão do projeto.

- [ ] **Step 3: Deploy dos arquivos `_shared/` tocados**

**Lição da Task 4 da Fase 1 (não repetir o erro)**: o caminho correto no HOST é `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/`, NUNCA `/home/deno/functions/` direto (esse é só o caminho DENTRO do container, via bind-mount — escrever lá fora do container cria um diretório órfão que o container nunca vê). Fazer backup `.bak_<timestamp>` de cada arquivo já existente antes de sobrescrever (`send-errors.ts`, `retry-policy.ts`, `whatsapp-send-guard.ts`) — os 3 novos em `_shared/whatsapp/` não têm versão anterior, não precisam de backup.

Upload via SFTP (paramiko) de:
- `supabase/functions/_shared/send-errors.ts`
- `supabase/functions/_shared/retry-policy.ts`
- `supabase/functions/_shared/whatsapp-send-guard.ts`
- `supabase/functions/_shared/whatsapp/meta.ts` (novo, criar diretório)
- `supabase/functions/_shared/whatsapp/meta-errors.ts` (novo)
- `supabase/functions/_shared/whatsapp/provider.ts` (novo)

- [ ] **Step 4: Deploy dos 2 Edge Functions modificados**

Upload de `supabase/functions/trigger-processor/index.ts` e `supabase/functions/flow-processor/index.ts` (com backup `.bak_<timestamp>` de cada um antes) pro mesmo caminho correto do bind-mount.

- [ ] **Step 5: Restart do container e boot-health-check**

```bash
docker restart dizpara_supabase-functions-1
```

Aguardar o container subir (`docker ps --filter name=dizpara_supabase-functions-1 --format "{{.Status}}"` até `Up`), depois confirmar que **nenhuma outra Edge Function quebrou** — `trigger-processor` e `flow-processor` são invocadas internamente (não têm endpoint público testável via curl simples da mesma forma que `meta-embedded-signup-callback`); a confirmação real vem do teste funcional do Step 6. Como sinal rápido, checar os logs do container (`docker logs dizpara_supabase-functions-1 --tail 50`) por qualquer `worker boot error` relacionado a `trigger-processor`/`flow-processor`/`_shared/whatsapp` — deve estar limpo.

- [ ] **Step 6: Teste de regressão Evolution (fazer ANTES do teste novo, pra isolar causa se algo quebrar)**

Disparar um envio real via `trigger-processor` E via `flow-processor` usando uma instância **Evolution** de teste já existente (nunca org de cliente real). Confirmar que o comportamento é idêntico ao de antes desta fase — nenhuma mudança perceptível.

- [ ] **Step 7: Teste funcional real com a instância `meta_official`**

Usando o número de teste grátis da Meta (mesmo usado na verificação da Fase 1 — `phone_number_id`/`waba_id`/token em `Acessos/Meta.md`) e a org de teste "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`):

1. Inserir manualmente uma instância `whatsapp_instances` com `provider='meta_official'`, `status='connected'`, `phone_number_id`/`waba_id`/`meta_access_token` reais do número de teste (mesmo padrão do teste de banco já feito na Fase 1 — mas desta vez a linha PRECISA persistir de verdade, sem `ROLLBACK`, já que o teste depende de uma automação/fluxo real conseguir ler essa linha).
2. Criar uma automação (trigger) simples de teste que dispare `send_whatsapp` pra essa instância, direcionada a um lead de teste cujo telefone seja um dos até 5 números "destinatário verificado" do número de teste da Meta.
3. Disparar a automação de verdade e confirmar: (a) a mensagem chega no WhatsApp do destinatário verificado; (b) `transactional_send_log` ganhou uma linha `status='sent'` com `wa_message_id` no metadata; (c) nenhum erro 500/exceção não tratada nos logs do container.
4. Repetir o mesmo teste via um Flow simples (não-automação) que use `resource: 'whatsapp'` apontando pra mesma instância, confirmando o mesmo resultado pelo `flow-processor`.
5. Forçar pelo menos 1 erro real pra validar a classificação: enviar pra um número FORA da lista de destinatários verificados do número de teste (a Meta deve rejeitar) e confirmar que `transactional_send_log` grava `status='failed'` com uma mensagem de erro clara (não um JSON cru sem tratamento).
6. **Limpar os dados de teste** ao final: apagar a automação/fluxo de teste e a instância `meta_official` de teste inserida no passo 1 (`DELETE FROM whatsapp_instances WHERE id = '<id-de-teste>'`) — não deixar lixo de teste na org "DizPara Admin".

- [ ] **Step 8: Marcar o plano como concluído**

```bash
git add docs/superpowers/plans/2026-09-18-whatsapp-api-oficial-fase2-provider-envio-plan.md
git commit -m "$(cat <<'EOF'
docs: marca a Fase 2 (provedor e envio) da API oficial do WhatsApp como concluida

trigger-processor e flow-processor enviando via Meta Cloud API em
producao, testado com o numero de teste gratis da Meta (mensagem
recebida de verdade, log gravado, erro classificado corretamente) e
regressao Evolution confirmada sem mudanca de comportamento.
send-whatsapp (motor de campanhas) fica pra uma Fase 2b separada.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push origin main
```
