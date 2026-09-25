# Bloco 5 — Pagamento, revalidação de conexão Meta e fix do sync travado

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** dar ao canal oficial da Meta um sinal PROATIVO de saúde/pagamento da WABA (checklist no card da conexão), revalidar automaticamente se um número Meta ainda existe (hoje só a Evolution tem essa reconciliação), e corrigir 2 bugs de código reais que travam a barra de progresso de sincronização de contatos/histórico em "0%" para sempre.

**Arquitetura:** um módulo puro novo (`_shared/whatsapp/waba-health.ts`) encapsula a leitura de saúde da WABA via Graph API e a lógica de classificação (`deriveBillingStatus`). Três pontos de chamada usam esse módulo: sob demanda (`check-whatsapp-status`, disparado pelo reconciliador que a tela de Conexões já roda ao abrir a página), logo após conectar (`meta-embedded-signup-callback`) e no cron diário (`meta-token-refresh`). O frontend lê as colunas já existentes (`billing_status`, `waba_health`, migration 532, já espelhadas em `database.ts`) num hook + componente novos. Os dois bugs do sync travado são fixes pontuais e independentes em `handle-contact-sync.ts`/`handle-history-sync.ts` — não dependem de nada do resto do bloco, podem ser feitos em qualquer ordem.

**Tech stack:** Deno (Edge Functions), React 18 + TanStack Query, Postgres (Supabase self-hosted).

**Contexto herdado (não redescobrir, já confirmado nesta sessão):**
- `_shared/whatsapp/meta.ts` já expõe `metaGraphGet(path, accessToken): Promise<{ok, status, rawBody}>` (linha 54) — base pra `fetchWabaHealth`.
- Decisão do spike S5 (Bloco 0, `docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md:26-33`): `primary_funding_id`/`currency` NÃO são legíveis por Tech Provider. O sinal real é `GET /{phone_number_id}?fields=health_status,quality_rating,messaging_limit_tier` — o `health_status` tem uma lista de entidades, cada uma com `can_send_message` (`AVAILABLE`/`LIMITED`/`BLOCKED`) e `errors[]` (cada erro com `error_code`). Erro `141006` = "There is an error with the payment method" → billing `missing`. `can_send_message: BLOCKED` sem 141006 → `blocked`. `LIMITED` → `limited`. `AVAILABLE` → `ok`. O shape exato de `entities[]` (nome do campo que identifica o tipo de entidade) nunca foi confirmado byte-a-byte — o parser deve ser defensivo (escanear todos os erros de todas as entidades, não assumir um índice fixo), mesmo padrão já usado em `handle-history-sync.ts`/`handle-contact-sync.ts` pra payloads nunca vistos ao vivo.
- Migration 532 (já aplicada em produção) adicionou em `whatsapp_instances`: `billing_status text NOT NULL DEFAULT 'unknown'` (CHECK: `unknown|ok|missing|limited|blocked`), `billing_checked_at timestamptz`, `waba_currency text`, `waba_health jsonb`, e o trigger `trg_prevent_whatsapp_instance_meta_state_update` (função `prevent_whatsapp_instance_meta_state_update()`) que bloqueia UPDATE dessas colunas (+ `quality_rating`, `messaging_limit_tier`) pra qualquer role que não seja `service_role`/`postgres`/`supabase_admin`. Edge Functions rodam como `service_role` — todo UPDATE feito a partir de código Deno já passa livre.
- `src/shared/types/database.ts` (`DbWhatsAppInstance`, linhas 235-241) **já tem** os 4 campos novos espelhados — nenhum trabalho de tipo a fazer no frontend.
- Nenhum arquivo `_shared/whatsapp/waba-health.ts` existe ainda — nome livre.

---

### Task 1: `_shared/whatsapp/waba-health.ts` — módulo puro de leitura/classificação de saúde da WABA

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/waba-health.ts`
- Criar: `supabase/functions/_shared/whatsapp/waba-health.test.ts`

- [ ] **Passo 1: escrever os testes primeiro (TDD)**

```ts
// supabase/functions/_shared/whatsapp/waba-health.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { deriveBillingStatus, isPhoneNumberGone } from './waba-health.ts'

Deno.test('deriveBillingStatus: erro 141006 em qualquer entidade -> missing', () => {
  const health = {
    entities: [
      { entity_type: 'PHONE_NUMBER', can_send_message: 'AVAILABLE', errors: [] },
      { entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 141006, error_description: 'payment' }] },
    ],
  }
  assertEquals(deriveBillingStatus(health), 'missing')
})

Deno.test('deriveBillingStatus: BLOCKED sem 141006 -> blocked', () => {
  const health = { entities: [{ entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 999999 }] }] }
  assertEquals(deriveBillingStatus(health), 'blocked')
})

Deno.test('deriveBillingStatus: LIMITED -> limited', () => {
  const health = { entities: [{ entity_type: 'WABA', can_send_message: 'LIMITED', errors: [] }] }
  assertEquals(deriveBillingStatus(health), 'limited')
})

Deno.test('deriveBillingStatus: AVAILABLE em todas as entidades -> ok', () => {
  const health = {
    entities: [
      { entity_type: 'PHONE_NUMBER', can_send_message: 'AVAILABLE', errors: [] },
      { entity_type: 'WABA', can_send_message: 'AVAILABLE', errors: [] },
    ],
  }
  assertEquals(deriveBillingStatus(health), 'ok')
})

Deno.test('deriveBillingStatus: sem health_status nenhum -> unknown', () => {
  assertEquals(deriveBillingStatus(undefined), 'unknown')
  assertEquals(deriveBillingStatus({}), 'unknown')
  assertEquals(deriveBillingStatus({ entities: [] }), 'unknown')
})

Deno.test('deriveBillingStatus: shape totalmente inesperado nao lanca, cai em unknown', () => {
  // deno-lint-ignore no-explicit-any
  const garbage = { entities: 'nao-e-array' } as any
  assertEquals(deriveBillingStatus(garbage), 'unknown')
})

Deno.test('isPhoneNumberGone: HTTP 404 -> true', () => {
  assertEquals(isPhoneNumberGone(404, '{}'), true)
})

Deno.test('isPhoneNumberGone: erro Graph code 100 (objeto nao existe) -> true', () => {
  const body = JSON.stringify({ error: { code: 100, message: 'Unsupported get request. Object with ID does not exist' } })
  assertEquals(isPhoneNumberGone(400, body), true)
})

Deno.test('isPhoneNumberGone: erro Graph code 190 (token invalido) -> false, nao e sinal de numero apagado', () => {
  const body = JSON.stringify({ error: { code: 190, message: 'Invalid OAuth access token' } })
  assertEquals(isPhoneNumberGone(401, body), false)
})

Deno.test('isPhoneNumberGone: 200 ok -> false', () => {
  assertEquals(isPhoneNumberGone(200, '{"health_status":{}}'), false)
})

Deno.test('isPhoneNumberGone: corpo nao-JSON nao lanca -> false (defensivo)', () => {
  assertEquals(isPhoneNumberGone(400, 'not json'), false)
})
```

- [ ] **Passo 2: rodar os testes e confirmar que falham (arquivo ainda não existe)**

Rodar: `cd supabase/functions && deno test --config deno.json --no-check --allow-env _shared/whatsapp/waba-health.test.ts`
Esperado: erro de módulo não encontrado (`waba-health.ts` ainda não existe).

- [ ] **Passo 3: implementar `waba-health.ts`**

```ts
// supabase/functions/_shared/whatsapp/waba-health.ts
//
// Saúde/pagamento da WABA (Fase 3, Bloco 5) -- decisão do spike S5 (Bloco 0,
// docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md:26-33):
// primary_funding_id/currency NÃO são legíveis por um Tech Provider comum
// (erro 10 / campo omitido). O sinal real de pagamento é health_status:
// GET /{phone_number_id}?fields=health_status,quality_rating,messaging_limit_tier
// -- health_status.entities[] traz can_send_message (AVAILABLE/LIMITED/BLOCKED)
// e errors[] (cada um com error_code). Erro 141006 = "There is an error with
// the payment method" -- confirmado ao vivo contra a WABA de teste sem cartão.
//
// O shape exato de entities[] nunca foi confirmado campo-a-campo (ex.: nome
// exato do campo que identifica o tipo de entidade) -- por isso o parser
// abaixo NUNCA assume um índice fixo nem um nome de campo específico pra
// distinguir WABA de PHONE_NUMBER: escaneia os `errors[]` de TODAS as
// entidades, e o pior status de `can_send_message` entre todas. Mesmo padrão
// defensivo já usado em handle-history-sync.ts/handle-contact-sync.ts pra
// payloads nunca vistos byte-a-byte.

import { metaGraphGet } from './meta.ts'

export type BillingStatus = 'unknown' | 'ok' | 'missing' | 'limited' | 'blocked'

const PAYMENT_ERROR_CODE = 141006

interface HealthEntity {
  can_send_message?: string
  errors?: { error_code?: number }[]
}

interface HealthStatusShape {
  entities?: HealthEntity[]
}

// Nunca lança -- entrada pode vir de JSON.parse de um payload real da Meta
// cujo shape exato não é garantido. Qualquer formato inesperado cai em
// 'unknown', nunca trava a leitura do resto da resposta.
export function deriveBillingStatus(healthStatus: unknown): BillingStatus {
  const entities = (healthStatus as HealthStatusShape | undefined)?.entities
  if (!Array.isArray(entities) || entities.length === 0) return 'unknown'

  const hasPaymentError = entities.some(e =>
    Array.isArray(e?.errors) && e.errors.some(err => err?.error_code === PAYMENT_ERROR_CODE)
  )
  if (hasPaymentError) return 'missing'

  const statuses = entities.map(e => e?.can_send_message).filter((s): s is string => typeof s === 'string')
  if (statuses.length === 0) return 'unknown'
  if (statuses.includes('BLOCKED')) return 'blocked'
  if (statuses.includes('LIMITED')) return 'limited'
  if (statuses.every(s => s === 'AVAILABLE')) return 'ok'
  return 'unknown'
}

// Sinal de "número não existe mais na Meta" -- mesmo espírito do tratamento
// de 404 já usado pra Evolution em check-whatsapp-status/index.ts:194-236,
// mas a Graph API não devolve 404 puro pra ID inválido: devolve 400 com
// error.code=100 ("Unsupported get request... does not exist"). Nunca trata
// 401/erro de token (code 190) como "número apagado" -- token vencido não
// significa que o número sumiu, e marcar como disconnected nesse caso
// destruiria uma conexão válida por um problema de token, não de número.
export function isPhoneNumberGone(status: number, rawBody: string): boolean {
  if (status === 404) return true
  if (status !== 400) return false
  try {
    const parsed = JSON.parse(rawBody) as { error?: { code?: number } }
    return parsed?.error?.code === 100
  } catch {
    return false
  }
}

export interface WabaHealthResult {
  ok: boolean
  isGone: boolean
  billingStatus: BillingStatus
  qualityRating: string | null
  messagingLimitTier: string | null
  rawHealth: unknown
}

// GET único que alimenta os 3 call sites (check-whatsapp-status sob demanda,
// meta-embedded-signup-callback pós-conexão, meta-token-refresh no cron
// diário) -- nunca lança, todo erro de rede/parse vira ok:false com os
// demais campos em estado neutro (o chamador decide o que fazer).
export async function fetchWabaHealth(phoneNumberId: string, accessToken: string): Promise<WabaHealthResult> {
  const res = await metaGraphGet(
    `/${encodeURIComponent(phoneNumberId)}?fields=health_status,quality_rating,messaging_limit_tier`,
    accessToken,
  )
  if (!res.ok) {
    return {
      ok: false,
      isGone: isPhoneNumberGone(res.status, res.rawBody),
      billingStatus: 'unknown',
      qualityRating: null,
      messagingLimitTier: null,
      rawHealth: null,
    }
  }
  let parsed: { health_status?: unknown; quality_rating?: string; messaging_limit_tier?: string }
  try {
    parsed = JSON.parse(res.rawBody)
  } catch {
    return { ok: false, isGone: false, billingStatus: 'unknown', qualityRating: null, messagingLimitTier: null, rawHealth: null }
  }
  return {
    ok: true,
    isGone: false,
    billingStatus: deriveBillingStatus(parsed.health_status),
    qualityRating: parsed.quality_rating ?? null,
    messagingLimitTier: parsed.messaging_limit_tier ?? null,
    rawHealth: parsed.health_status ?? null,
  }
}
```

- [ ] **Passo 4: rodar os testes e confirmar que passam**

Rodar: `cd supabase/functions && deno test --config deno.json --no-check --allow-env _shared/whatsapp/waba-health.test.ts`
Esperado: `11 passed | 0 failed`.

- [ ] **Passo 5: commit**

```bash
git add supabase/functions/_shared/whatsapp/waba-health.ts supabase/functions/_shared/whatsapp/waba-health.test.ts
git commit -m "feat(whatsapp-oficial): modulo puro de saude/pagamento da WABA (waba-health.ts)"
```

---

### Task 2: fix do sync de contatos travado em 0% (`handle-contact-sync.ts`)

**Contexto (achado nesta sessão, ver memória `project_meta_sync_stuck_at_zero_2026_09_25`):** `triggerSingleSync` (`meta-embedded-signup-callback/coexistence.ts:350-360`) insere a linha em `whatsapp_history_sync_log` com `status='in_progress'` antes de pedir o sync à Meta. NADA no código atualiza essa linha pra `completed` -- `handleContactSync` só escreve em `whatsapp_synced_contacts`, nunca em `whatsapp_history_sync_log`. Resultado: a barra "Contatos da agenda" fica em "Sincronizando... 0%" pra sempre, mesmo quando os contatos chegam e são processados com sucesso.

**Arquivos:**
- Modificar: `supabase/functions/meta-whatsapp-webhook/handle-contact-sync.ts`
- Modificar: `supabase/functions/meta-whatsapp-webhook/handle-contact-sync.test.ts`

- [ ] **Passo 1: escrever o teste que expõe o bug**

Ler `handle-contact-sync.test.ts` primeiro pra seguir o padrão de mock de `supabase` já usado no arquivo (provavelmente um objeto fake com `.from()` encadeável registrando chamadas). Adicionar:

```ts
Deno.test('handleContactSync marca whatsapp_history_sync_log como completed apos processar o payload', async () => {
  const calls: { table: string; op: string; payload?: unknown }[] = []
  const supabase = {
    from(table: string) {
      return {
        update(payload: unknown) {
          calls.push({ table, op: 'update', payload })
          return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }
        },
        upsert(payload: unknown, _opts: unknown) {
          calls.push({ table, op: 'upsert', payload })
          return Promise.resolve({ error: null })
        },
        select: () => ({ eq: () => ({ in: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null }) }) }) }) }) }),
      }
    },
  }
  await handleContactSync(supabase, 'inst-1', 'org-1', { state_sync: [] })
  const logCall = calls.find(c => c.table === 'whatsapp_history_sync_log')
  if (!logCall) throw new Error('esperava uma chamada gravando whatsapp_history_sync_log, nenhuma encontrada')
})
```

(Ajustar a forma exata do mock pro padrão real já existente no arquivo -- o objetivo do teste é só confirmar que ALGUMA escrita em `whatsapp_history_sync_log` acontece, mesmo com `state_sync: []` vazio, já que a Meta pode entregar um sync sem nenhum contato novo e isso ainda é "concluído".)

- [ ] **Passo 2: rodar o teste e confirmar que falha**

Rodar: `cd supabase/functions && deno test --config deno.json --no-check --allow-env meta-whatsapp-webhook/handle-contact-sync.test.ts`
Esperado: FALHA ("esperava uma chamada...").

- [ ] **Passo 3: implementar o fix**

Em `handle-contact-sync.ts`, depois do loop `for (const item of items) { ... }` (fecha na linha 80 atual, antes do `}` de fechamento da função `handleContactSync`), adicionar:

```ts
  // smb_app_state_sync é um sync de disparo ÚNICO (não paginado como
  // `history`, que tem phase/chunk_order) -- qualquer entrega válida deste
  // webhook, mesmo com state_sync=[] (nenhum contato novo), é o sync inteiro
  // concluído. Sem isso, a linha gravada por triggerSingleSync
  // (coexistence.ts:350-360, status='in_progress' antes da chamada de rede)
  // nunca é atualizada -- a UI (CoexistenceSyncStatus.tsx) fica mostrando
  // "Sincronizando... 0%" pra sempre mesmo com sucesso total. Bug real
  // confirmado ao vivo em 2026-09-25 (ver CLAUDE.md/memória do projeto).
  const { error: logError } = await supabase.from('whatsapp_history_sync_log')
    .update({ status: 'completed', progress: 100, completed_at: new Date().toISOString() })
    .eq('instance_id', instanceId).eq('sync_type', 'smb_app_state_sync').eq('phase', 0)
  if (logError) console.error('[handle-contact-sync] falha ao marcar sync de contatos como concluído:', logError.message)
```

- [ ] **Passo 4: rodar o teste e confirmar que passa**

Rodar o mesmo comando do Passo 2. Esperado: PASSA.

- [ ] **Passo 5: rodar a suíte inteira do arquivo (garantir que nada quebrou)**

Rodar: `cd supabase/functions && deno test --config deno.json --no-check --allow-env meta-whatsapp-webhook/handle-contact-sync.test.ts`
Esperado: todos os testes do arquivo passam (o antigo + o novo).

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/handle-contact-sync.ts supabase/functions/meta-whatsapp-webhook/handle-contact-sync.test.ts
git commit -m "fix(whatsapp-oficial): sync de contatos marca conclusao em whatsapp_history_sync_log"
```

---

### Task 3: fix do sync de histórico travado em 0% no formato achatado (`handle-history-sync.ts`)

**Contexto:** `handleHistorySync` só atualiza `whatsapp_history_sync_log` no formato ANINHADO (`value.history[].threads[]`, quando `block.phase !== undefined`, linhas 101-118 do arquivo atual). O formato ACHATADO (`value.messages[]`, linhas 125-129) processa e grava as mensagens mas nunca toca no log — comentário do próprio autor já documentava isso ("sem bloco de fase aqui, não há progresso pra atualizar"). Sem nenhum sinal de fase/chunk nesse formato, tratamos qualquer entrega no formato achatado como o sync inteiro (mesma decisão já tomada pra `smb_app_state_sync` na Task 2 — não há como saber se vem mais coisa depois, e a barra travada em 0% pra sempre é pior que marcar completo cedo demais).

**Arquivos:**
- Modificar: `supabase/functions/meta-whatsapp-webhook/handle-history-sync.ts`
- Modificar: `supabase/functions/meta-whatsapp-webhook/handle-history-sync.test.ts`

- [ ] **Passo 1: escrever o teste que expõe o bug**

Seguindo o padrão de mock já existente no arquivo de teste (mesmo espírito do mock da Task 2), adicionar um caso cobrindo o payload achatado:

```ts
Deno.test('handleHistorySync (formato achatado) marca whatsapp_history_sync_log como completed', async () => {
  const calls: { table: string; op: string }[] = []
  const supabase = {
    from(table: string) {
      return {
        update: () => { calls.push({ table, op: 'update' }); return { eq: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }) } },
        upsert: () => { calls.push({ table, op: 'upsert' }); return Promise.resolve({ error: null }) },
        insert: () => Promise.resolve({ error: null }),
        select: () => ({ eq: () => ({ in: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null }) }) }) }) }) }),
      }
    },
  }
  await handleHistorySync(supabase, 'inst-1', 'org-1', {
    metadata: { display_phone_number: '5581999999999' },
    messages: [], // formato achatado, sem nenhuma mensagem processável, ainda assim e' uma entrega valida
  })
  const logCall = calls.find(c => c.table === 'whatsapp_history_sync_log')
  if (!logCall) throw new Error('esperava marcar conclusao em whatsapp_history_sync_log mesmo no formato achatado')
})
```

- [ ] **Passo 2: rodar o teste e confirmar que falha**

Rodar: `cd supabase/functions && deno test --config deno.json --no-check --allow-env meta-whatsapp-webhook/handle-history-sync.test.ts`

- [ ] **Passo 3: implementar o fix**

Em `handle-history-sync.ts`, o bloco do formato achatado hoje é (linhas 121-129):

```ts
  // Formato achatado: value.messages[] -- usado quando a Meta não agrupa por
  // fase/thread (mesmo shape de `messages` normal). Sem bloco de fase aqui,
  // não há progresso pra atualizar em whatsapp_history_sync_log -- só grava
  // as mensagens em si.
  for (const msg of value?.messages ?? []) {
    const contactPhone = msg?.history_context?.from_me ? msg?.to : msg?.from
    if (!contactPhone) continue
    await persistHistoryMessage(supabase, instanceId, orgId, contactPhone, businessPhone, msg)
  }
}
```

Substituir por (só entra nesse ramo quando `value.history` está ausente/vazio E `value.messages` está PRESENTE no payload -- `value?.messages !== undefined` distingue "chegou um payload de history no formato achatado" de "chegou um payload sem nada relevante", que não deveria marcar nada como concluído):

```ts
  // Formato achatado: value.messages[] -- usado quando a Meta não agrupa por
  // fase/thread (mesmo shape de `messages` normal). Sem bloco de fase aqui,
  // a Meta nunca confirmou como esse formato reflete múltiplas entregas
  // (payload real nunca visto ao vivo neste projeto -- ver cabeçalho do
  // arquivo) -- tratamos QUALQUER entrega neste formato como o sync inteiro
  // concluído: alternativa seria deixar a barra de progresso travada em 0%
  // pra sempre (bug real confirmado ao vivo em 2026-09-25, mesma classe do
  // fix de smb_app_state_sync em handle-contact-sync.ts).
  const isFlatFormat = value?.messages !== undefined
  for (const msg of value?.messages ?? []) {
    const contactPhone = msg?.history_context?.from_me ? msg?.to : msg?.from
    if (!contactPhone) continue
    await persistHistoryMessage(supabase, instanceId, orgId, contactPhone, businessPhone, msg)
  }
  if (isFlatFormat) {
    const { error } = await supabase.from('whatsapp_history_sync_log')
      .update({ status: 'completed', progress: 100, completed_at: new Date().toISOString() })
      .eq('instance_id', instanceId).eq('sync_type', 'history').eq('phase', 0)
    if (error) console.error('[handle-history-sync] falha ao marcar sync de historico (formato achatado) como concluido:', error.message)
  }
}
```

- [ ] **Passo 4: rodar o teste e confirmar que passa**

Rodar o mesmo comando do Passo 2.

- [ ] **Passo 5: rodar a suíte inteira do arquivo**

Rodar: `cd supabase/functions && deno test --config deno.json --no-check --allow-env meta-whatsapp-webhook/handle-history-sync.test.ts`
Esperado: todos os testes passam, incluindo os que já existiam pro formato aninhado (confirmar que o `isFlatFormat` não dispara nesse caminho, já que `value.messages` fica `undefined` no payload aninhado real usado por esses testes).

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/handle-history-sync.ts supabase/functions/meta-whatsapp-webhook/handle-history-sync.test.ts
git commit -m "fix(whatsapp-oficial): sync de historico (formato achatado) marca conclusao em whatsapp_history_sync_log"
```

---

### Task 4: `check-whatsapp-status` ganha revalidação de saúde da Meta sob demanda

**Arquivos:**
- Modificar: `supabase/functions/check-whatsapp-status/index.ts`

**Contexto:** o bloco `meta_official` de hoje (linhas 158-185) só faz uma coisa: se `force_register && phone_number_id`, registra o webhook. Fora isso, devolve `inst.status` cru sem checar nada na Meta. Vamos adicionar um segundo flag independente, `refresh_waba_health`, que dispara `fetchWabaHealth` e atualiza as colunas da migration 532 -- incluindo desconectar a instância se o número não existir mais na Meta (paridade com o tratamento de 404 que a Evolution já tem nas linhas 194-236, sem duplicar aquele código).

- [ ] **Passo 1: ler o parsing do body atual (linhas 118-127) pra confirmar o formato exato antes de editar**

```ts
118  let body: any
119  try {
120    body = await req.json()
...
126  const instance_id = body.instance_id
127  const force_register = body.force_register === true
```

- [ ] **Passo 2: adicionar o parsing do novo flag logo abaixo da linha 127**

```ts
  const refresh_waba_health = body.refresh_waba_health === true
```

- [ ] **Passo 3: substituir o bloco `meta_official` (linhas 158-185) inteiro**

De:

```ts
  if (inst.provider === 'meta_official') {
    if (!force_register || !inst.phone_number_id) {
      return new Response(JSON.stringify({
        status: inst.status,
        reason: 'meta_official_not_applicable',
        message: 'Verificação de status via Evolution não se aplica a instâncias da API oficial da Meta.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
    const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
    if (tokenErr || !accessToken) {
      return new Response(JSON.stringify({
        status: inst.status,
        webhook_registered: false,
        reason: 'meta_token_unavailable',
        message: 'Token da Meta indisponível para essa instância.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
    const result = await registerMetaWebhook(inst.phone_number_id, accessToken)
    await supabase.from('whatsapp_instances').update({ webhook_registered: result.success }).eq('id', instance_id)
    return new Response(JSON.stringify({
      status: inst.status,
      webhook_registered: result.success,
      reason: result.success ? 'meta_webhook_registered' : 'meta_webhook_registration_failed',
      message: result.success
        ? 'Webhook da Meta registrado com sucesso.'
        : `Não foi possível registrar o webhook da Meta: ${result.error ?? 'erro desconhecido'}`,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
```

Para:

```ts
  if (inst.provider === 'meta_official') {
    if ((!force_register && !refresh_waba_health) || !inst.phone_number_id) {
      return new Response(JSON.stringify({
        status: inst.status,
        reason: 'meta_official_not_applicable',
        message: 'Verificação de status via Evolution não se aplica a instâncias da API oficial da Meta.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
    const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
    if (tokenErr || !accessToken) {
      return new Response(JSON.stringify({
        status: inst.status,
        webhook_registered: false,
        reason: 'meta_token_unavailable',
        message: 'Token da Meta indisponível para essa instância.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Saúde/pagamento (Bloco 5, Fase 3) -- roda ANTES do registro de webhook
    // pra que, se o número tiver sido apagado na Meta, a resposta já reflita
    // 'disconnected' sem tentar registrar webhook num número morto.
    let effectiveStatus = inst.status
    if (refresh_waba_health) {
      const health = await fetchWabaHealth(inst.phone_number_id, accessToken)
      if (health.isGone) {
        effectiveStatus = 'disconnected'
        await supabase.from('whatsapp_instances').update({ status: 'disconnected' }).eq('id', instance_id)
      } else if (health.ok) {
        await supabase.from('whatsapp_instances').update({
          billing_status: health.billingStatus,
          billing_checked_at: new Date().toISOString(),
          waba_health: health.rawHealth,
          ...(health.qualityRating ? { quality_rating: health.qualityRating } : {}),
          ...(health.messagingLimitTier ? { messaging_limit_tier: health.messagingLimitTier } : {}),
        }).eq('id', instance_id)
      }
    }

    if (effectiveStatus === 'disconnected') {
      return new Response(JSON.stringify({
        status: 'disconnected',
        reason: 'meta_phone_number_gone',
        message: 'Este número não foi encontrado na Meta -- provavelmente foi removido/desvinculado direto no WhatsApp Manager.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    if (!force_register) {
      return new Response(JSON.stringify({
        status: effectiveStatus,
        reason: 'meta_waba_health_refreshed',
        message: 'Saúde da WABA atualizada.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    const result = await registerMetaWebhook(inst.phone_number_id, accessToken)
    await supabase.from('whatsapp_instances').update({ webhook_registered: result.success }).eq('id', instance_id)
    return new Response(JSON.stringify({
      status: effectiveStatus,
      webhook_registered: result.success,
      reason: result.success ? 'meta_webhook_registered' : 'meta_webhook_registration_failed',
      message: result.success
        ? 'Webhook da Meta registrado com sucesso.'
        : `Não foi possível registrar o webhook da Meta: ${result.error ?? 'erro desconhecido'}`,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
```

- [ ] **Passo 4: adicionar o import**

No topo do arquivo, junto dos outros imports de `_shared/whatsapp/`:

```ts
import { fetchWabaHealth } from '../_shared/whatsapp/waba-health.ts'
```

(confirmar o caminho relativo real comparando com um import já existente no mesmo arquivo, ex. de `registerMetaWebhook` -- usar a mesma profundidade de `../`.)

- [ ] **Passo 5: `deno check` comparado ao baseline**

```bash
cd supabase/functions
git stash push -- check-whatsapp-status/index.ts
deno check --config deno.json check-whatsapp-status/index.ts 2>&1 | grep -c error
git stash pop
deno check --config deno.json check-whatsapp-status/index.ts 2>&1 | grep -c error
```

O segundo número não pode ser maior que o primeiro (nenhum erro NOVO).

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/check-whatsapp-status/index.ts
git commit -m "feat(whatsapp-oficial): check-whatsapp-status revalida saude/pagamento da WABA sob demanda"
```

---

### Task 5: revalidação automática no reconciliador da tela de Conexões

**Arquivos:**
- Modificar: `src/features/settings/Connections.tsx`

**Contexto:** o `useEffect` de reconciliação automática (linhas 1122-1160) já roda uma vez por org a cada 5 minutos ao abrir a tela, mas o filtro `candidates` (linha 1137-1140) só inclui `i.provider === 'evolution'`. Instâncias Meta nunca são revalidadas automaticamente -- é exatamente o gap que fez o card de conexão ficar "Conectado" pra sempre depois de um número apagado na Meta (achado ao vivo em 2026-09-23, ver memória `project_meta_disconnect_no_recovery_path_2026_09_23`).

- [ ] **Passo 1: estender o filtro `candidates`**

De:

```ts
    const candidates = instances.filter(i =>
      i.provider === 'evolution' &&
      (i.status === 'connected' || i.status === 'qr_pending' || i.status === 'disconnected')
    )
    if (candidates.length === 0) return
    ;(async () => {
      let anyChanged = false
      for (const inst of candidates) {
        try {
          // force_register=true para instâncias connected: garante que o webhook
          // na Evolution inclui o header de auth (fix para instâncias criadas sem ele)
          const r = await callEdge('check-whatsapp-status', {
            instance_id: inst.id,
            force_register: inst.status === 'connected',
          })
          if (r?.deleted || (r?.status && r.status !== inst.status)) anyChanged = true
        } catch {
          // Silencioso — não interrompe a UI por erro de reconciliação
        }
      }
      if (anyChanged) refetchInstances()
    })()
```

Para:

```ts
    const evolutionCandidates = instances.filter(i =>
      i.provider === 'evolution' &&
      (i.status === 'connected' || i.status === 'qr_pending' || i.status === 'disconnected')
    )
    // Bloco 5 (Fase 3): paridade com Evolution -- revalida se o número Meta
    // ainda existe de verdade na Graph API. Só instâncias 'connected' (uma já
    // 'disconnected' não precisa reconfirmar todo carregamento de página).
    const metaCandidates = instances.filter(i => i.provider === 'meta_official' && i.status === 'connected')
    if (evolutionCandidates.length === 0 && metaCandidates.length === 0) return
    ;(async () => {
      let anyChanged = false
      for (const inst of evolutionCandidates) {
        try {
          // force_register=true para instâncias connected: garante que o webhook
          // na Evolution inclui o header de auth (fix para instâncias criadas sem ele)
          const r = await callEdge('check-whatsapp-status', {
            instance_id: inst.id,
            force_register: inst.status === 'connected',
          })
          if (r?.deleted || (r?.status && r.status !== inst.status)) anyChanged = true
        } catch {
          // Silencioso — não interrompe a UI por erro de reconciliação
        }
      }
      for (const inst of metaCandidates) {
        try {
          const r = await callEdge('check-whatsapp-status', { instance_id: inst.id, refresh_waba_health: true })
          if (r?.status && r.status !== inst.status) anyChanged = true
        } catch {
          // Silencioso — mesmo raciocínio do bloco Evolution acima
        }
      }
      if (anyChanged) refetchInstances()
    })()
```

- [ ] **Passo 2: `pnpm build` (confirma que não quebrou nada de tipo)**

- [ ] **Passo 3: commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "feat(whatsapp-oficial): reconciliador automatico da tela de Conexoes tambem revalida instancias Meta"
```

---

### Task 6: saúde da WABA logo após conectar (`meta-embedded-signup-callback`)

**Arquivos:**
- Modificar: `supabase/functions/meta-embedded-signup-callback/index.ts`

**Contexto:** o `instanceRow` salvo no callback (linhas 497-534, confirmado nesta sessão) nunca inclui `billing_status`/`waba_health`. Adicionar uma checagem best-effort logo depois do INSERT/UPDATE bem-sucedido -- **nunca bloqueia nem falha a conexão** se a checagem der erro (a conexão em si já está garantida; isso é só um enriquecimento).

- [ ] **Passo 1: ler o trecho ao redor de `saved`/`saveErr` (linhas 532-534 e o que vem logo depois) pra confirmar onde a resposta de sucesso é montada, antes de inserir o código novo**

- [ ] **Passo 2: adicionar a checagem logo após confirmar `!saveErr && saved`, ANTES do `return` de sucesso da função**

```ts
  // Bloco 5 (Fase 3): melhor esforço -- popula billing_status/waba_health já
  // na conexão inicial, sem esperar o primeiro refresh sob demanda ou o cron
  // diário. Nunca bloqueia a conexão: qualquer falha aqui só fica em log.
  try {
    const health = await fetchWabaHealth(phone_number_id, accessToken)
    if (health.ok) {
      await supabase.from('whatsapp_instances').update({
        billing_status: health.billingStatus,
        billing_checked_at: new Date().toISOString(),
        waba_health: health.rawHealth,
      }).eq('id', saved!.id)
    }
  } catch (e) {
    console.error('[meta-embedded-signup-callback] falha ao checar saude da WABA pos-conexao (nao bloqueante):', e instanceof Error ? e.message : String(e))
  }
```

(Confirmar o nome exato da variável que guarda o `accessToken` no escopo desse trecho do arquivo real -- pelo `instanceRow` já lido, é `accessToken`, linha 520.)

- [ ] **Passo 3: adicionar o import**

```ts
import { fetchWabaHealth } from '../_shared/whatsapp/waba-health.ts'
```

- [ ] **Passo 4: `deno check` comparado ao baseline** (mesmo padrão do Passo 5 da Task 4, mas em `meta-embedded-signup-callback/index.ts`)

- [ ] **Passo 5: rodar a suíte de testes do arquivo, se existir (`meta-embedded-signup-callback/*.test.ts`)** -- confirmar que nada quebrou (o `supabase` mock usado nos testes existentes provavelmente precisa de um `.update()` extra encadeável; se os testes falharem por causa disso, ajustar o mock nos testes existentes pra aceitar a chamada extra, não pular o `try/catch` de produção).

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/meta-embedded-signup-callback/index.ts
git commit -m "feat(whatsapp-oficial): callback de conexao Meta ja popula saude/pagamento da WABA"
```

---

### Task 7: saúde da WABA no cron diário (`meta-token-refresh`)

**Arquivos:**
- Modificar: `supabase/functions/meta-token-refresh/index.ts`

**Contexto:** o cron hoje só busca instâncias `meta_official` com `meta_token_expires_at` a menos de 10 dias de vencer (linhas ~53-57) -- não cobre todas as conexões Meta ativas. Vamos adicionar um SEGUNDO loop, independente do de renovação de token, que roda a checagem de saúde em TODAS as instâncias `meta_official` conectadas -- sem precisar de cron novo (mesmo agendamento diário já existente).

- [ ] **Passo 1: ler o arquivo inteiro de novo antes de editar, confirmando a query de busca das instâncias expirando (linhas ~53-57) e o formato do loop existente (linha ~74) pra replicar o mesmo padrão de try/catch por item**

- [ ] **Passo 2: adicionar, depois do loop de renovação de token existente (antes do fechamento do handler), um segundo bloco**

```ts
  // Bloco 5 (Fase 3): saúde/pagamento da WABA -- roda em TODAS as instâncias
  // meta_official conectadas (não só as com token vencendo), já que é o
  // único cron diário deste canal e refresh_waba_health via
  // check-whatsapp-status só dispara quando alguém abre a tela de Conexões.
  const { data: allMetaInstances } = await supabase
    .from('whatsapp_instances')
    .select('id, phone_number_id')
    .eq('provider', 'meta_official')
    .eq('status', 'connected')

  for (const inst of allMetaInstances ?? []) {
    if (!inst.phone_number_id) continue
    try {
      const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
      if (tokenErr || !accessToken) continue
      const health = await fetchWabaHealth(inst.phone_number_id, accessToken)
      if (health.isGone) {
        await supabase.from('whatsapp_instances').update({ status: 'disconnected' }).eq('id', inst.id)
        continue
      }
      if (health.ok) {
        await supabase.from('whatsapp_instances').update({
          billing_status: health.billingStatus,
          billing_checked_at: new Date().toISOString(),
          waba_health: health.rawHealth,
          ...(health.qualityRating ? { quality_rating: health.qualityRating } : {}),
          ...(health.messagingLimitTier ? { messaging_limit_tier: health.messagingLimitTier } : {}),
        }).eq('id', inst.id)
      }
    } catch (e) {
      console.error(`[meta-token-refresh] falha ao checar saude da WABA da instancia ${inst.id} (Bloco 5):`, e instanceof Error ? e.message : String(e))
    }
  }
```

- [ ] **Passo 3: adicionar o import**

```ts
import { fetchWabaHealth } from '../_shared/whatsapp/waba-health.ts'
```

- [ ] **Passo 4: `deno check` comparado ao baseline** (mesmo padrão de sempre)

- [ ] **Passo 5: rodar a suíte de testes do arquivo, se existir**

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/meta-token-refresh/index.ts
git commit -m "feat(whatsapp-oficial): cron diario tambem atualiza saude/pagamento de todas as instancias Meta"
```

---

### Task 8: checklist de ativação no card da conexão (frontend)

**Arquivos:**
- Criar: `src/features/whatsapp/components/MetaActivationChecklist.tsx`
- Modificar: `src/features/settings/Connections.tsx`

**Contexto:** hoje o card só tem um aviso REATIVO de pagamento (`hasBillingIssue`, linhas 2192-2213, baseado em `error_kind='billing_not_configured'` dos últimos 7 dias em `campaign_recipients` -- só aparece DEPOIS de uma falha real de envio). O checklist novo é PROATIVO, lendo `inst.billing_status`/`inst.waba_health` (populados pelas Tasks 4/6/7) antes de qualquer envio falhar. Os dois convivem -- não remover o banner reativo existente.

- [ ] **Passo 1: criar o componente**

```tsx
// src/features/whatsapp/components/MetaActivationChecklist.tsx
//
// Checklist proativo de ativação da conexão Meta (Bloco 5, Fase 3) -- lê
// billing_status/waba_health (migration 532, populados por
// check-whatsapp-status/meta-embedded-signup-callback/meta-token-refresh).
// Convive com o banner REATIVO de pagamento já existente em Connections.tsx
// (hasBillingIssue, baseado em error_kind='billing_not_configured' de envios
// que já falharam) -- este aqui é o sinal ANTES da falha.
import { useQuery } from '@tanstack/react-query'
import { CheckCircle, Warning, Circle } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import type { DbWhatsAppInstance } from '@/shared/types/database'

interface Props {
  instance: DbWhatsAppInstance
}

export function MetaActivationChecklist({ instance }: Props) {
  const { data: hasApprovedTemplate } = useQuery({
    queryKey: ['whatsapp-has-approved-template', instance.id],
    queryFn: async () => {
      const { count } = await supabase
        .from('whatsapp_templates')
        .select('id', { count: 'exact', head: true })
        .eq('instance_id', instance.id)
        .eq('status', 'approved')
      return (count ?? 0) > 0
    },
  })

  const billingOk = instance.billing_status === 'ok'
  const billingUnknown = instance.billing_status === 'unknown'
  const allDone = billingOk && hasApprovedTemplate === true

  // Selo compacto quando tudo certo -- não ocupa espaço permanente no card
  // de uma conexão que já está 100% configurada.
  if (allDone) {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-green-700 dark:text-green-400">
        <CheckCircle size={13} weight="fill" />
        Conexão totalmente ativada
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-border bg-muted/20 px-3.5 py-2.5 space-y-1.5">
      <p className="text-[11px] font-semibold text-muted-foreground">Checklist de ativação</p>
      <ChecklistItem done label="Conectado" />
      <ChecklistItem
        done={billingOk}
        pending={billingUnknown}
        label={
          billingUnknown
            ? 'Pagamento — verificando…'
            : billingOk
              ? 'Pagamento configurado'
              : 'Pagamento pendente no WhatsApp Manager'
        }
        action={!billingOk && !billingUnknown ? (
          <a
            href="https://business.facebook.com/wa/manage/home/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] font-semibold text-brand-blue hover:underline"
          >
            Configurar
          </a>
        ) : undefined}
      />
      <ChecklistItem
        done={hasApprovedTemplate === true}
        label={hasApprovedTemplate === true ? '1º template aprovado' : 'Aguardando 1º template aprovado'}
      />
      <p className="text-[10px] text-muted-foreground/80 pt-0.5">
        Cadastre o pagamento em Real (BRL) — a Meta exige moeda local até 30/06/2027.
      </p>
    </div>
  )
}

function ChecklistItem({ done, pending, label, action }: { done: boolean; pending?: boolean; label: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 text-[11px]">
        {done
          ? <CheckCircle size={13} weight="fill" className="text-green-600 flex-shrink-0" />
          : pending
            ? <Circle size={13} className="text-muted-foreground flex-shrink-0" />
            : <Warning size={13} weight="fill" className="text-amber-500 flex-shrink-0" />
        }
        <span className={done ? 'text-foreground' : 'text-muted-foreground'}>{label}</span>
      </div>
      {action}
    </div>
  )
}
```

- [ ] **Passo 2: verificar se `CheckCircle`/`Warning`/`Circle` já são usados em outro lugar do projeto vindos de `@phosphor-icons/react`** (grep rápido) -- confirmar que os nomes de ícone existem nesse pacote antes de assumir (a biblioteca já é usada extensivamente no projeto, mas o NOME exato do ícone precisa bater).

- [ ] **Passo 3: integrar no card, em `Connections.tsx`, logo após o bloco `{showCoexistenceStatus && <CoexistenceSyncStatus instanceId={inst.id} />}` (linha 2215) e antes do bloco de custo estimado (linha 2219)**

```tsx
                  {isMetaOfficial && inst.status === 'connected' && (
                    <MetaActivationChecklist instance={inst} />
                  )}
```

- [ ] **Passo 4: adicionar o import no topo de `Connections.tsx`**

```tsx
import { MetaActivationChecklist } from '@/features/whatsapp/components/MetaActivationChecklist'
```

- [ ] **Passo 5: `pnpm build`**

- [ ] **Passo 6: commit**

```bash
git add src/features/whatsapp/components/MetaActivationChecklist.tsx src/features/settings/Connections.tsx
git commit -m "feat(whatsapp-oficial): checklist proativo de ativacao (pagamento + 1o template) no card da conexao Meta"
```

---

### Task 9: botão "Reconectar" para instância Meta desconectada

**Arquivos:**
- Modificar: `src/features/settings/Connections.tsx`

**Contexto:** hoje o botão "Reconectar via QR" (linhas 2087-2099) só aparece pra `provider === 'evolution'`. Uma instância Meta marcada `disconnected` (pelas Tasks 4/7, ou pelo fix já entregue em 2026-09-23 via "Desconectar" manual) não tem NENHUM caminho de reconexão no card -- o usuário precisaria saber, por conta própria, que precisa usar o botão genérico "Conectar API oficial" no topo da página. Como a reconexão é casada por `phone_number_id` no backend (`meta-embedded-signup-callback/index.ts:295-298`, `isReconnect = !!existing`), reconectar o MESMO número atualiza a linha existente em vez de duplicar -- então o botão pode simplesmente chamar a mesma função `connectMetaOfficial()` já usada pelo botão do topo.

- [ ] **Passo 1: adicionar o botão logo após o bloco "Reconectar via QR — apenas Evolution" (linhas 2087-2099), antes do bloco "Reiniciar"**

```tsx
                {/* Reconectar — Meta, quando a instância foi marcada
                    desconectada (número apagado/desvinculado no WhatsApp
                    Manager, Bloco 5). Reusa connectMetaOfficial (mesma
                    função do botão genérico "Conectar API oficial" do topo
                    da página) -- o backend casa por phone_number_id
                    (meta-embedded-signup-callback/index.ts:295-298) e
                    atualiza a linha existente em vez de duplicar. */}
                {isMetaOfficial && inst.status === 'disconnected' && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={connectMetaOfficial}
                    disabled={metaConnecting}
                  >
                    {metaConnecting ? <CircleNotch size={12} className="animate-spin" /> : <QrCode size={12} />}
                    Reconectar
                  </Button>
                )}
```

(Confirmar que `metaConnecting`/`connectMetaOfficial` já estão no escopo do componente onde este JSX vive -- ambos já existem no mesmo arquivo, linhas 1273+ e usados no botão do topo.)

- [ ] **Passo 2: `pnpm build`**

- [ ] **Passo 3: commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "feat(whatsapp-oficial): botao Reconectar para instancia Meta desconectada"
```

---

### Task 10: verificação final e atualização de documentação/memória

- [ ] **Passo 1: rodar a suíte completa do backend**

```bash
cd supabase/functions
deno test --config deno.json --no-check --allow-env --permit-no-files .
```
Esperado: nenhum teste NOVO falhando (baseline pré-existente já documentado em memória — 1 falha conhecida de `stripe-prices.test.ts` sem `--allow-read`, não relacionada).

- [ ] **Passo 2: rodar `pnpm build` e a suíte vitest completa do frontend**

```bash
pnpm build
pnpm vitest run
```

- [ ] **Passo 3: dry-run mental de migration** -- este bloco NÃO introduz nenhuma migration nova (só usa colunas já existentes da 532). Confirmar que nenhuma task acima tentou criar SQL novo.

- [ ] **Passo 4: atualizar CLAUDE.md** com os 2 achados reais deste bloco (mesma seção "Armadilhas que já causaram incidente real", se o padrão se repetir de forma generalizável, ou pelo menos registrar em memória do projeto):
  - "Uma linha de log de progresso gravada ANTES de uma chamada assíncrona precisa de um caminho de conclusão EXPLÍCITO no handler do webhook de retorno — sem isso, mesmo o caminho de sucesso total deixa a UI mostrando 'travado' pra sempre" (classe de bug nova, mas correlata à família "lógica que parece implementada mas nunca foi" já documentada no CLAUDE.md).

- [ ] **Passo 5: atualizar a memória do projeto**
  - `project_meta_sync_stuck_at_zero_2026_09_25.md`: marcar RESOLVIDO, referenciar os commits das Tasks 2/3.
  - `project_meta_disconnect_no_recovery_path_2026_09_23.md`: marcar a parte "detecção automática ainda pendente" como RESOLVIDA, referenciar os commits das Tasks 4/5/7/9.
  - `project_whatsapp_fase3_status_2026_09_25.md`: adicionar seção "Bloco 5 — CONCLUÍDO", resumindo as 10 tasks.
  - `~/.claude/plans/eventual-toasting-diffie.md`: marcar Bloco 5 como ✅ CONCLUÍDO.

- [ ] **Passo 6: NÃO fazer deploy em produção nesta task** — backend (Edge Functions) e frontend deste bloco ficam junto com os Blocos 3/4b já pendentes de deploy, aguardando confirmação explícita do usuário (padrão já estabelecido nesta sessão: migração/deploy real sempre pede confirmação separada).
