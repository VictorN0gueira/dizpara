# WhatsApp — Mudança de cobrança da Meta (1º/out/2026): adaptação, visibilidade+upsell e blindagem Tech Provider

> **Para quem for executar:** use **subagent-driven-development** (agente fresco por task, review em 2 estágios). Cada task tem checkbox `- [ ]` pra rastrear.

**Goal:** sobreviver sem falha silenciosa à mudança de cobrança da Meta (mensagens de serviço/UTILITY-na-janela deixam de ser grátis a partir de 1º/out/2026), transformar o custo novo em transparência+upsell, e blindar a conta Tech Provider da DizPara contra risco reputacional de WABAs de clientes ruins.

**Arquitetura:** reusa 3 padrões já provados no projeto — notificação de billing (`campaign-billing-pause.ts`), RPC admin agregadora (`admin_whatsapp_campaign_health`, migration 509) e o guard de envio compartilhado (`whatsapp-send-guard.ts`). Nenhum SKU novo de cobrança (cliente paga a Meta direto, DizPara nunca é cobrada — decisão de negócio travada).

**Tech Stack:** Supabase (Postgres + Edge Functions Deno), React/Vite, Stripe (não usado neste plano — sem SKU novo).

---

## Contexto (não repetir em cada task — leia uma vez)

A partir de 1º/out/2026: mensagens de serviço (resposta livre dentro da janela de 24h) e templates UTILITY dentro da janela deixam de ser grátis. Cota grátis: 1.000 mensagens de serviço/mês por WABA. Cada cliente paga a Meta direto com a própria WABA — a DizPara nunca é cobrada.

Hoje, quando um envio falha por `billing_not_configured` (código Meta 131042, já classificado por `classifyMetaError` em `supabase/functions/_shared/whatsapp/meta-errors.ts:52`):
- **Campanhas**: já tratado — `meta-whatsapp-webhook/handle-statuses.ts:89-111` chama `pauseCampaignForMetaBilling` (`_shared/whatsapp/campaign-billing-pause.ts`), que pausa a campanha e notifica o dono da org.
- **Automações** (`trigger-processor/index.ts:891-900`) e **Fluxos PLUS** (`flow-processor/index.ts:1078-1081`): classificam o erro mas só logam (`logError`/`logTransactionalSend`) e propagam a exceção — **nenhuma notificação chega ao cliente**. Isso é o hotfix urgente (Bloco H).

Padrão de notificação já usado no projeto (`notifications` insert), confirmado em 2 lugares (`campaign-billing-pause.ts:44-50` e `meta-whatsapp-webhook/account-update.ts:136-144`): colunas `org_id`, `title`, `body`, `type` (`'error'|'warning'`), `link`, `category` (adicionada na migration `300_notifications_category.sql`).

Rota real de Conexões confirmada em `src/app/App.tsx:296`: `/connections` (não `/configuracoes/conexoes`, que é um link desatualizado já existente em `account-update.ts` — não mexer nele, fora de escopo).

Padrão de RPC admin agregadora cross-org já provado: `admin_whatsapp_campaign_health()` (migration `509_admin_whatsapp_campaign_health.sql`) — `SECURITY DEFINER`, checa `is_platform_admin()` dentro da função, `GRANT EXECUTE ... TO authenticated` (o check interno substitui o REVOKE granular), consumida em `src/features/admin/AdminSystem.tsx:120-126` via `supabase.rpc(...)` + `useQuery` com `refetchInterval`.

`recordOutbound` (`_shared/whatsapp/record-outbound.ts`) é o **único** ponto de gravação de outbound Meta, chamado pelos 3 motores (`send-whatsapp`, `trigger-processor`, `flow-processor`) — já recebe `variant: 'template'|'free'` como parâmetro mas hoje não persiste isso em `whatsapp_messages`.

---

## BLOCO H — HOTFIX (prioridade máxima, sai antes do resto)

### Task H1: Criar helper de notificação de falha de billing (com dedup)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/notify-org-billing-failure.ts`
- Create: `supabase/functions/_shared/whatsapp/notify-org-billing-failure.test.ts`

- [ ] **Step 1: Escrever o helper**

```typescript
// supabase/functions/_shared/whatsapp/notify-org-billing-failure.ts
//
// Notifica o dono da org quando um envio de mensagem de serviço (resposta
// livre) falha por billing_not_configured (código Meta 131042) FORA do
// motor de campanhas. trigger-processor e flow-processor já classificam o
// erro com classifyMetaError (meta-errors.ts) mas hoje só logam e propagam
// a exceção -- silencioso pro cliente (achado real, 2026-09-30, motivado
// pela mudança de cobrança da Meta em 1º/out/2026: mensagem de serviço
// deixa de ser grátis, então uma WABA sem pagamento configurado vai
// começar a falhar em envios que antes sempre funcionavam).
//
// Mesmo padrão de insert em `notifications` já usado por
// _shared/whatsapp/campaign-billing-pause.ts (campanhas) e
// meta-whatsapp-webhook/account-update.ts (qualidade RED/YELLOW). Sem nada
// pra "pausar" aqui -- automações/fluxos são disparados por evento, não têm
// o conceito de "campanha em andamento" pra colocar em pausa.
//
// Dedup: sem isso, toda automação disparada por lead geraria 1 notificação
// por falha -- um bot de qualificação de IA recebendo várias mensagens/dia
// numa WABA sem pagamento geraria uma notificação idêntica por mensagem.
// Verifica se já existe notificação da mesma categoria pra essa org nas
// últimas 6h antes de inserir. Em caso de falha na checagem de dedup,
// prefere notificar demais a nunca avisar um problema real de pagamento.
export interface NotifyOrgBillingFailureParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceName: string
}

export const BILLING_FAILURE_NOTIFICATION_CATEGORY = 'whatsapp_service_billing'
const DEDUP_WINDOW_HOURS = 6

export async function notifyOrgBillingFailure(params: NotifyOrgBillingFailureParams): Promise<void> {
  const { supabase, orgId, instanceName } = params
  const since = new Date(Date.now() - DEDUP_WINDOW_HOURS * 60 * 60 * 1000).toISOString()

  const { data: recent, error: lookupError } = await supabase
    .from('notifications')
    .select('id')
    .eq('org_id', orgId)
    .eq('category', BILLING_FAILURE_NOTIFICATION_CATEGORY)
    .gte('created_at', since)
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('[notify-org-billing-failure] falha ao checar dedup, notificando mesmo assim:', lookupError.message)
  } else if (recent) {
    return
  }

  const { error: insertError } = await supabase.from('notifications').insert({
    org_id: orgId,
    title: 'Pagamento pendente na Meta — respostas automáticas de WhatsApp podem estar falhando',
    body: `A WABA da instância "${instanceName}" não tem forma de pagamento configurada ou excedeu a cota gratuita de mensagens de atendimento da Meta. Automações, Fluxos PLUS e a qualificação por IA podem parar de responder pelo WhatsApp até isso ser resolvido. Configure em business.facebook.com/wa/manage/home/.`,
    type: 'error',
    link: '/connections',
    category: BILLING_FAILURE_NOTIFICATION_CATEGORY,
  })

  if (insertError) {
    console.error('[notify-org-billing-failure] falha ao gravar notificação:', insertError.message)
  }
}
```

- [ ] **Step 2: Escrever o teste**

```typescript
// supabase/functions/_shared/whatsapp/notify-org-billing-failure.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { notifyOrgBillingFailure, BILLING_FAILURE_NOTIFICATION_CATEGORY } from './notify-org-billing-failure.ts'

Deno.test('notifica quando não há notificação recente', async () => {
  const inserted: Record<string, unknown>[] = []
  const fake = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: null, error: null } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  await notifyOrgBillingFailure({ supabase: fake, orgId: 'org-1', instanceName: 'teste-zap' })
  assertEquals(inserted.length, 1)
  assertEquals(inserted[0].org_id, 'org-1')
  assertEquals(inserted[0].category, BILLING_FAILURE_NOTIFICATION_CATEGORY)
  assertEquals(inserted[0].type, 'error')
})

Deno.test('NÃO notifica de novo dentro da janela de dedup', async () => {
  const inserted: Record<string, unknown>[] = []
  const fake = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: { id: 'existing-notif' }, error: null } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  await notifyOrgBillingFailure({ supabase: fake, orgId: 'org-1', instanceName: 'teste-zap' })
  assertEquals(inserted.length, 0)
})

Deno.test('notifica mesmo se a checagem de dedup falhar (fail-open)', async () => {
  const inserted: Record<string, unknown>[] = []
  const fake = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: null, error: { message: 'timeout' } } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  await notifyOrgBillingFailure({ supabase: fake, orgId: 'org-2', instanceName: 'zap-2' })
  assertEquals(inserted.length, 1)
})
```

- [ ] **Step 3: Rodar o teste**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/notify-org-billing-failure.test.ts`
Expected: 3 passed.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/whatsapp/notify-org-billing-failure.ts supabase/functions/_shared/whatsapp/notify-org-billing-failure.test.ts
git commit -m "feat(whatsapp): helper de notificacao de falha de billing com dedup"
```

---

### Task H2: Usar o helper no trigger-processor

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts` (~linha 891-900, dentro de `actionSendWhatsApp`)

- [ ] **Step 1: Ler o trecho atual pra confirmar que as linhas não mudaram**

Leia `supabase/functions/trigger-processor/index.ts` nas linhas 880-900. Confirme que o bloco é:
```typescript
if (!dispatchResult.result.ok) {
  const kind = classifyMetaError(dispatchResult.result.rawError ?? '')
  console.error(`[actionSendWhatsApp] Meta API retornou ${dispatchResult.result.status} (kind=${kind}):`, dispatchResult.result.rawError)
  await logTransactionalSend(supabase, {
    channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
    status: 'failed', errorMessage: `Meta API error: ${dispatchResult.result.status}`,
    metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: kind },
  })
  throw new Error(`Meta API error: ${dispatchResult.result.status}`)
}
```
Se as linhas mudaram, localize este bloco por conteúdo (procure por `classifyMetaError(dispatchResult.result.rawError` dentro de `actionSendWhatsApp`).

- [ ] **Step 2: Adicionar o import**

No topo do arquivo, junto aos outros imports de `_shared/whatsapp/`, adicione:
```typescript
import { notifyOrgBillingFailure } from '../_shared/whatsapp/notify-org-billing-failure.ts'
```

- [ ] **Step 3: Chamar o helper quando `kind === 'billing_not_configured'`**

Substitua o bloco do Step 1 por:
```typescript
if (!dispatchResult.result.ok) {
  const kind = classifyMetaError(dispatchResult.result.rawError ?? '')
  console.error(`[actionSendWhatsApp] Meta API retornou ${dispatchResult.result.status} (kind=${kind}):`, dispatchResult.result.rawError)
  await logTransactionalSend(supabase, {
    channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
    status: 'failed', errorMessage: `Meta API error: ${dispatchResult.result.status}`,
    metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: kind },
  })
  if (kind === 'billing_not_configured') {
    await notifyOrgBillingFailure({ supabase, orgId: trigger.org_id, instanceName: inst.instance_name ?? inst.id }).catch((e: unknown) =>
      console.error('[actionSendWhatsApp] notifyOrgBillingFailure falhou:', e),
    )
  }
  throw new Error(`Meta API error: ${dispatchResult.result.status}`)
}
```

Confirme que a variável `inst` (a instância WhatsApp já carregada mais acima na função, usada em `inst.id`/`inst.phone_number_id` nas linhas anteriores) está no escopo deste bloco — ela já é usada logo acima em `dispatchMetaMessage({..., instanceId: inst.id, phoneNumberId: inst.phone_number_id ?? '', ...})`, então está garantidamente acessível aqui. Se o nome da coluna de nome da instância não for `instance_name`, confira o `.select(...)` que carrega `inst` e ajuste (o padrão usado no resto do projeto, ex. `campaign-billing-pause.ts`, é `instance.name`/`inst.name` — confirme contra o select real desta função antes de aplicar).

- [ ] **Step 4: Rodar deno check comparando com baseline**

Run:
```bash
git stash push -- supabase/functions/trigger-processor/index.ts
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | grep -c error
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | grep -c error
```
Expected: mesma contagem de erros antes/depois (baseline do projeto tem erros pré-existentes de tipagem de cliente Supabase — o que importa é não crescer).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "fix(whatsapp): notifica cliente quando automacao falha por billing da Meta"
```

---

### Task H3: Usar o helper no flow-processor

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts` (~linha 1078-1081)

- [ ] **Step 1: Confirmar o trecho atual**

Leia `supabase/functions/flow-processor/index.ts` nas linhas 1075-1115. Confirme:
```typescript
if (!dispatchResult.result.ok) {
  const kind = classifyMetaError(dispatchResult.result.rawError ?? '')
  throw new Error(`Meta API error: ${dispatchResult.result.status} (${kind})`)
}
```
seguido, mais abaixo, do `catch (sendErr)` que grava `logTransactionalSend` e re-lança (`throw sendErr`).

- [ ] **Step 2: Adicionar o import**

```typescript
import { notifyOrgBillingFailure } from '../_shared/whatsapp/notify-org-billing-failure.ts'
```

- [ ] **Step 3: Notificar antes de lançar**

Substitua:
```typescript
if (!dispatchResult.result.ok) {
  const kind = classifyMetaError(dispatchResult.result.rawError ?? '')
  throw new Error(`Meta API error: ${dispatchResult.result.status} (${kind})`)
}
```
por:
```typescript
if (!dispatchResult.result.ok) {
  const kind = classifyMetaError(dispatchResult.result.rawError ?? '')
  if (kind === 'billing_not_configured') {
    await notifyOrgBillingFailure({ supabase, orgId, instanceName: instance.instance_name ?? instance.id }).catch((e: unknown) =>
      console.error('[flow-processor] notifyOrgBillingFailure falhou:', e),
    )
  }
  throw new Error(`Meta API error: ${dispatchResult.result.status} (${kind})`)
}
```
Confirme o nome exato da variável de instância neste escopo (é `instance` — já usada em `instance.phone_number_id`/`instance.provider` nas linhas anteriores do mesmo bloco) e o nome da coluna do nome da instância (mesma checagem do Step 3 da Task H2).

- [ ] **Step 4: deno check vs baseline**

Mesmo comando da Task H2 Step 4, trocando o arquivo para `flow-processor/index.ts`.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "fix(whatsapp): notifica cliente quando fluxo PLUS falha por billing da Meta"
```

---

### Task H4: Deploy do hotfix (requer confirmação explícita do usuário antes de aplicar em produção)

**Files:** nenhum arquivo novo — deploy dos 3 já commitados (`_shared/whatsapp/notify-org-billing-failure.ts`, `trigger-processor/index.ts`, `flow-processor/index.ts`).

- [ ] **Step 1: Rodar suíte completa localmente**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: mesma contagem do baseline documentado da sessão + 3 novos testes do helper passando, 0 regressão.

- [ ] **Step 2: Pedir confirmação explícita ao usuário antes de tocar produção** (padrão já estabelecido no projeto — nunca pular esta pausa).

- [ ] **Step 3: Deploy via SSH** (script Python+paramiko, mesmo padrão já usado nesta sessão): backup `.bak_<timestamp>` dos 2 arquivos existentes no servidor, upload dos 3 arquivos (`_shared/whatsapp/notify-org-billing-failure.ts` é novo — subir mesmo assim, é dependência dos outros 2), `docker restart` do container de functions.

- [ ] **Step 4: Boot-health-check**

Confirmar `trigger-processor` e `flow-processor` respondendo 401/400/403 (nunca 500) via curl no IP interno do container (padrão já descoberto nesta sessão: `172.19.0.8:9000`, mas reconfirmar o IP atual via `docker inspect` antes, pode ter mudado num restart).

---

## FASE A — Metering correto e fundação de visibilidade

### Task A1: Preço real da categoria SERVICE

**Files:**
- Create: `supabase/migrations/537_service_message_pricing_oct2026.sql`

- [ ] **Step 1: ANTES de aplicar — confirmar a tarifa real**

O rate card oficial da Meta pra BR está publicado como CSV/PDF em `business.whatsapp.com/products/platform-pricing#rates` (não acessível via fetch direto — confirmado nesta investigação). Antes de aplicar esta migration em produção, baixar o CSV/PDF real (via WhatsApp Manager do cliente ou o painel de Business Manager da DizPara) e confirmar o valor de SERVICE pra BR. Best-effort documentado nesta sessão (Wati, fonte especializada): "the service-message rate is the same as the applicable utility template rate in your market" — e a linha UTILITY/BR já cadastrada no banco é `0.008000` USD (migration 522). Este plano usa `0.008000` como valor — **ajustar antes do `\i` real se o CSV baixado divergir**.

- [ ] **Step 2: Escrever a migration**

```sql
-- Migration 537 — tarifa real da categoria SERVICE (mensagem de
-- atendimento/resposta livre) a partir de 1º/out/2026, quando a Meta acaba
-- com a gratuidade que existia desde nov/2024 (ver CLAUDE.md e
-- docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md pro
-- contexto completo da mudança).
--
-- NÃO apaga nem sobrescreve a linha antiga (SERVICE/BR/0.000000,
-- effective_from 2026-09-21) -- resolvePriceUsd() em
-- _shared/whatsapp/usage-log.ts:70-86 já escolhe a linha de
-- effective_from mais recente <= hoje, então basta inserir a linha nova
-- pra ela passar a valer a partir de 1º/out sem quebrar o histórico já
-- gravado em whatsapp_official_usage_log com o preço antigo (0).
--
-- Valor: mesma tarifa de UTILITY/BR já cadastrada (0.008000 USD) -- fonte:
-- documentação de terceiro especializado confirma que "a tarifa de
-- mensagem de serviço é igual à tarifa de template UTILITY do mercado".
-- CONFIRMAR contra o rate card real (CSV/PDF) baixado do WhatsApp Manager
-- antes de aplicar em produção -- ver Task A1 do plano.
INSERT INTO public.whatsapp_conversation_prices (country, category, price_usd, effective_from, source)
VALUES ('BR', 'SERVICE', 0.008000, '2026-10-01', 'meta_pricing_change_2026_10_01')
ON CONFLICT (country, category, effective_from) DO NOTHING;
```

- [ ] **Step 3: Dry-run via SSH**

```sql
BEGIN;
\i /tmp/537_service_message_pricing_oct2026.sql
SELECT category, price_usd, effective_from FROM whatsapp_conversation_prices WHERE category = 'SERVICE' ORDER BY effective_from;
-- confirmar 2 linhas: 0.000000/2026-09-21 (preservada) e 0.008000/2026-10-01 (nova)
SELECT price_usd FROM whatsapp_conversation_prices WHERE country='BR' AND category='SERVICE' AND effective_from <= '2026-10-02' ORDER BY effective_from DESC LIMIT 1;
-- deve retornar 0.008000 (confirma que uma data em outubro já resolveria pro preço novo)
ROLLBACK;
```

- [ ] **Step 4: Pedir confirmação explícita e aplicar de verdade** (mesmo padrão de todas as migrations desta sessão — dry-run OK não dispensa a pergunta).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/537_service_message_pricing_oct2026.sql
git commit -m "fix(whatsapp): tarifa real de mensagem de servico a partir de 1/out/2026"
```

---

### Task A2: Coluna `variant` em `whatsapp_messages` + `recordOutbound` grava

**Files:**
- Create: `supabase/migrations/538_whatsapp_messages_variant.sql`
- Modify: `supabase/functions/_shared/whatsapp/record-outbound.ts`
- Modify: `supabase/functions/_shared/whatsapp/record-outbound.test.ts` (se existir; senão criar)

**Contexto:** `recordOutbound` já recebe `params.variant: 'template'|'free'` (vem de `dispatchResult.variant`, calculado dentro de `dispatchMetaMessage`) mas hoje não persiste isso em lugar nenhum. `'free'` numa instância `meta_official` É, por definição, uma mensagem de serviço (resposta livre, não-template) — o sinal que falta pra contar consumo aproximado de cota mensal (Task A3 usa isso).

- [ ] **Step 1: Migration**

```sql
-- Migration 538 — coluna `variant` em whatsapp_messages, pra distinguir
-- mensagem de TEMPLATE de mensagem de SERVIÇO (resposta livre) no outbound
-- via Meta. Necessário pra contar consumo aproximado da cota grátis mensal
-- de mensagens de serviço (1.000/mês por WABA, a partir de 1º/out/2026) --
-- ver docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md.
--
-- Nullable e sem default: só é preenchida por recordOutbound() pra envios
-- outbound via canal meta_official; linhas antigas e linhas do canal
-- Evolution (que não tem esse conceito) ficam NULL, e a agregação da
-- Task A3 já filtra por isso.
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS variant text CHECK (variant IN ('template', 'free'));

COMMENT ON COLUMN public.whatsapp_messages.variant IS
  'Só preenchida pra outbound via canal meta_official (recordOutbound): "free" = mensagem de serviço/resposta livre (conta pra cota grátis mensal da Meta), "template" = mensagem de template (regra de cobrança separada). NULL pra Evolution ou mensagens antigas.';
```

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i /tmp/538_whatsapp_messages_variant.sql
\d whatsapp_messages
-- confirmar a coluna `variant` aparece com o CHECK certo
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade (com confirmação do usuário)**

- [ ] **Step 4: Atualizar `recordOutbound` pra gravar `variant`**

Em `supabase/functions/_shared/whatsapp/record-outbound.ts`, no objeto `payload` dentro de `recordOutbound`, adicione a linha `variant: params.variant,` junto às outras chaves fixas (não condicionais como `interactive_sent`):
```typescript
export async function recordOutbound(params: RecordOutboundParams): Promise<void> {
  const payload: Record<string, unknown> = {
    org_id: params.orgId,
    instance_id: params.instanceId,
    lead_id: params.leadId,
    phone: params.phone,
    direction: 'outbound',
    body: params.renderedText || '[mídia]',
    external_id: params.waMessageId,
    status: 'delivered',
    sent_at: new Date().toISOString(),
    variant: params.variant,
  }
  // ... resto do arquivo sem alteração
```
Não é preciso mexer em nenhum dos 4 call sites (`send-whatsapp` x2, `trigger-processor`, `flow-processor`) — todos já passam `variant` como argumento pra `recordOutbound`.

- [ ] **Step 5: Teste**

Se `record-outbound.test.ts` já existir, adicione um caso confirmando que `variant` é repassado ao payload do insert. Se não existir, criar:
```typescript
// supabase/functions/_shared/whatsapp/record-outbound.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { recordOutbound } from './record-outbound.ts'

Deno.test('grava variant no payload de insert', async () => {
  let captured: Record<string, unknown> | null = null
  const fakeSupabase = {
    from(table: string) {
      assertEquals(table, 'whatsapp_messages')
      return {
        async insert(payload: Record<string, unknown>) {
          captured = payload
          return { error: null }
        },
      }
    },
  }
  await recordOutbound({
    supabase: fakeSupabase, orgId: 'org-1', instanceId: 'inst-1', leadId: 'lead-1', phone: '5511999999999',
    renderedText: 'Olá!', waMessageId: 'wamid.123', variant: 'free', interactive: null,
  })
  assertEquals(captured?.variant, 'free')
})
```

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/record-outbound.test.ts`

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/538_whatsapp_messages_variant.sql supabase/functions/_shared/whatsapp/record-outbound.ts supabase/functions/_shared/whatsapp/record-outbound.test.ts
git commit -m "feat(whatsapp): grava variant (template/free) no outbound pra contar cota de mensagens de servico"
```

---

### Task A3: RPC de agregação de consumo mensal por WABA

**Files:**
- Create: `supabase/migrations/539_whatsapp_service_message_usage.sql`

- [ ] **Step 1: Migration com a RPC de agregação**

```sql
-- Migration 539 — RPC de consumo APROXIMADO de mensagens de serviço do mês
-- civil corrente, por instância (WABA). "Aproximado" de propósito: a Meta é
-- a fonte autoritativa de cobrança (cliente paga direto, ver contexto no
-- plano) -- esta RPC conta pelo NOSSO outbound (whatsapp_messages.variant
-- = 'free', Task A2), não pela fatura real da Meta. Suficiente pra dar
-- visibilidade/alerta ao cliente, nunca deve ser apresentada como valor
-- exato ou cobrança oficial.
--
-- p_org_id = my_org_id(): protege contra virar oráculo cross-org (RPC
-- chamada direto pelo frontend via supabase.rpc, precisa ser RLS-aware).
CREATE OR REPLACE FUNCTION public.get_org_service_message_usage(p_org_id uuid)
RETURNS TABLE (
  instance_id uuid,
  instance_name text,
  service_messages_this_month bigint,
  free_quota_remaining_estimate bigint
)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    wi.id,
    wi.instance_name,
    COUNT(wm.id) AS service_messages_this_month,
    GREATEST(0, 1000 - COUNT(wm.id)) AS free_quota_remaining_estimate
  FROM public.whatsapp_instances wi
  LEFT JOIN public.whatsapp_messages wm
    ON wm.instance_id = wi.id
    AND wm.direction = 'outbound'
    AND wm.variant = 'free'
    AND wm.sent_at >= date_trunc('month', now())
  WHERE wi.org_id = p_org_id
    AND wi.provider = 'meta_official'
  GROUP BY wi.id, wi.instance_name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_org_service_message_usage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_service_message_usage(uuid) TO authenticated;
```

Confirmar que `public.my_org_id()` existe antes de usar (é usado extensivamente no projeto pra RLS — deve existir; se o nome real for diferente, ajustar pro helper real usado em outras RPCs RLS-aware deste projeto que recebem `p_org_id` como parâmetro — grep por `my_org_id()` em migrations existentes pra confirmar).

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i /tmp/539_whatsapp_service_message_usage.sql
SELECT has_function_privilege('anon', 'public.get_org_service_message_usage(uuid)', 'EXECUTE') AS anon_pode,
       has_function_privilege('authenticated', 'public.get_org_service_message_usage(uuid)', 'EXECUTE') AS auth_pode;
-- esperado: anon_pode=false, auth_pode=true
SELECT * FROM get_org_service_message_usage('1ebf2337-4e4e-4180-839b-3da2a7218f77');
-- rodar autenticado como usuário da própria org de teste (via RLS/SET LOCAL), não como superuser direto,
-- pra confirmar o RAISE EXCEPTION quando p_org_id não bate
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade (com confirmação)**

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/539_whatsapp_service_message_usage.sql
git commit -m "feat(whatsapp): RPC de consumo aproximado de mensagens de servico por WABA/mes"
```

---

### Task A4: `computeMetaCostEstimate` consciente de SERVICE e cota

**Files:**
- Modify: `src/features/campaigns/lib/computeMetaCostEstimate.ts`
- Modify: `src/features/campaigns/lib/computeMetaCostEstimate.test.ts`

**Contexto:** hoje `mode === 'free'` sempre retorna `payableCount: 0`. Isso deixa de ser verdade quando a WABA já usou a cota grátis do mês. Adicionar um parâmetro opcional `freeQuotaRemaining` (vindo da RPC da Task A3) — quando fornecido e menor que `recipientCount`, o excedente em modo `free`/parte-livre-do-`combined` passa a ser contado como pagável.

- [ ] **Step 1: Editar a interface e a função**

```typescript
// src/features/campaigns/lib/computeMetaCostEstimate.ts
//
// Estimativa de custo consciente do message_mode e da regra de billing da
// Meta (PMP): MARKETING é sempre cobrado por mensagem entregue;
// UTILITY/AUTHENTICATION só são cobrados FORA da janela de atendimento
// aberta -- dentro da janela essas 2 categorias são gratuitas mesmo
// enviadas via template.
//
// A partir de 1º/out/2026 (ver docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md),
// mensagem de SERVIÇO (modo 'free', e a parte livre do modo 'combined')
// deixa de ser sempre grátis -- só é grátis até a WABA consumir a cota
// mensal de 1.000 mensagens. `freeQuotaRemaining` é opcional e vem de uma
// consulta aproximada (get_org_service_message_usage) -- quando ausente
// (null/undefined), o comportamento anterior (sempre grátis) é preservado,
// já que não temos como saber a cota sem a consulta.
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { WhatsAppTemplateCategory } from '@/shared/types/database'

export interface MetaCostEstimateInput {
  mode: MessageMode
  category: WhatsAppTemplateCategory
  recipientCount: number
  outsideWindowCount: number
  priceUsd: number | null
  /** Quantas mensagens de serviço a WABA ainda pode mandar grátis este mês
   * (aproximado, via get_org_service_message_usage). null/undefined =
   * desconhecido, assume grátis (comportamento anterior). */
  freeQuotaRemaining?: number | null
  /** Preço de referência da categoria SERVICE (whatsapp_conversation_prices),
   * usado só quando o excedente da cota grátis precisa virar custo estimado. */
  servicePriceUsd?: number | null
}

export interface MetaCostEstimateResult {
  payableCount: number
  freeCount: number
  costUsd: number | null
  /** Quantos dos "grátis" na verdade excedem a cota mensal estimada (0 se
   * freeQuotaRemaining não foi informado ou é suficiente). */
  overFreeQuotaCount: number
}

export function computeMetaCostEstimate({
  mode, category, recipientCount, outsideWindowCount, priceUsd, freeQuotaRemaining, servicePriceUsd,
}: MetaCostEstimateInput): MetaCostEstimateResult {
  let payableCount: number
  let freeFormCount: number // quantos destinatários receberiam mensagem de SERVIÇO (livre) nesta estimativa

  if (mode === 'free') {
    payableCount = 0
    freeFormCount = recipientCount
  } else if (mode === 'combined') {
    payableCount = outsideWindowCount
    freeFormCount = recipientCount - outsideWindowCount
  } else {
    payableCount = category === 'MARKETING' ? recipientCount : outsideWindowCount
    freeFormCount = 0
  }

  let overFreeQuotaCount = 0
  let overFreeQuotaCostUsd = 0
  if (freeFormCount > 0 && typeof freeQuotaRemaining === 'number') {
    overFreeQuotaCount = Math.max(0, freeFormCount - Math.max(0, freeQuotaRemaining))
    if (overFreeQuotaCount > 0 && typeof servicePriceUsd === 'number') {
      overFreeQuotaCostUsd = overFreeQuotaCount * servicePriceUsd
    }
  }

  const freeCount = recipientCount - payableCount - overFreeQuotaCount
  const templateCostUsd = priceUsd === null ? null : payableCount * priceUsd
  const costUsd = templateCostUsd === null && overFreeQuotaCostUsd === 0
    ? null
    : (templateCostUsd ?? 0) + overFreeQuotaCostUsd

  return { payableCount, freeCount, costUsd, overFreeQuotaCount }
}
```

- [ ] **Step 2: Atualizar os testes existentes**

Leia `computeMetaCostEstimate.test.ts` inteiro primeiro. Os testes existentes que NÃO passam `freeQuotaRemaining` devem continuar passando sem alteração (comportamento default preservado). Adicione estes casos novos (ajuste a sintaxe exata de `expect`/`toBe`/`toBeCloseTo` pro framework real do arquivo — deve ser Vitest, confirme):

```typescript
test('modo free COM cota estourada conta excedente como pagável (overFreeQuotaCount)', () => {
  const result = computeMetaCostEstimate({
    mode: 'free', category: 'UTILITY', recipientCount: 50, outsideWindowCount: 0,
    priceUsd: null, freeQuotaRemaining: 10, servicePriceUsd: 0.008,
  })
  expect(result.payableCount).toBe(0)
  expect(result.overFreeQuotaCount).toBe(40)
  expect(result.costUsd).toBeCloseTo(40 * 0.008)
  expect(result.freeCount).toBe(10)
})

test('modo free SEM freeQuotaRemaining informado preserva comportamento antigo (tudo grátis)', () => {
  const result = computeMetaCostEstimate({
    mode: 'free', category: 'UTILITY', recipientCount: 50, outsideWindowCount: 0, priceUsd: null,
  })
  expect(result.overFreeQuotaCount).toBe(0)
  expect(result.costUsd).toBeNull()
  expect(result.freeCount).toBe(50)
})

test('modo combined: parte livre respeita cota, parte template continua com regra de categoria', () => {
  const result = computeMetaCostEstimate({
    mode: 'combined', category: 'UTILITY', recipientCount: 30, outsideWindowCount: 10,
    priceUsd: 0.008, freeQuotaRemaining: 5, servicePriceUsd: 0.008,
  })
  expect(result.payableCount).toBe(10)
  expect(result.overFreeQuotaCount).toBe(15)
  expect(result.freeCount).toBe(5)
  expect(result.costUsd).toBeCloseTo(10 * 0.008 + 15 * 0.008)
})
```

- [ ] **Step 3: Rodar os testes**

Run: `pnpm vitest run src/features/campaigns/lib/computeMetaCostEstimate.test.ts`
Expected: todos passando, incluindo os 3 novos.

- [ ] **Step 4: Build**

Run: `pnpm build`
Expected: limpo (os call sites de `computeMetaCostEstimate` em `MetaCostEstimate.tsx`/`WindowSplitSummary.tsx`/`CampaignCreateModal.tsx` continuam compilando porque os campos novos são opcionais).

- [ ] **Step 5: Commit**

```bash
git add src/features/campaigns/lib/computeMetaCostEstimate.ts src/features/campaigns/lib/computeMetaCostEstimate.test.ts
git commit -m "feat(whatsapp): estimativa de custo considera cota gratuita de mensagem de servico"
```

*(Nota pro executor: esta task deixa a função PRONTA pra receber a cota real, mas não conecta `MetaCostEstimate.tsx`/`WindowSplitSummary.tsx` a `get_org_service_message_usage` — isso fica registrado como fast-follow no fim do plano, não bloqueia o restante.)*

---

## FASE B — Visibilidade premium + upsell (sem SKU novo)

### Task B1: Painel de consumo de mensagens de serviço em Conexões

**Files:**
- Modify: `src/features/settings/Connections.tsx` (~linhas 1075-1099, onde já soma `cost_usd` do mês)

- [ ] **Step 1: Ler o bloco atual**

Leia `src/features/settings/Connections.tsx` nas linhas 1050-1110 pra confirmar a query existente que soma `cost_usd` de `whatsapp_official_usage_log` por instância no mês corrente, e o componente/card onde isso é renderizado (provavelmente perto do `MetaActivationChecklist`).

- [ ] **Step 2: Adicionar a query de consumo aproximado**

Junto à query existente de custo, adicione uma nova busca (React Query) chamando a RPC da Task A3:
```typescript
const { data: serviceUsage } = useQuery({
  queryKey: ['meta-service-message-usage', org?.id],
  queryFn: async () => {
    if (!org?.id) return []
    const { data, error } = await supabase.rpc('get_org_service_message_usage', { p_org_id: org.id })
    if (error) throw error
    return data as { instance_id: string; instance_name: string; service_messages_this_month: number; free_quota_remaining_estimate: number }[]
  },
  enabled: !!org?.id,
})
```

- [ ] **Step 3: Renderizar, por instância `meta_official`, um bloco de consumo**

No card/seção da instância Meta (perto de `MetaActivationChecklist`), adicionar:
```tsx
{serviceUsage?.find(u => u.instance_id === instance.id) && (() => {
  const usage = serviceUsage.find(u => u.instance_id === instance.id)!
  const isNearLimit = usage.free_quota_remaining_estimate <= 100
  const isOverLimit = usage.free_quota_remaining_estimate === 0
  return (
    <div className={`mt-2 rounded-lg border px-3 py-2 text-xs ${isOverLimit ? 'border-red-500/30 bg-red-500/5 text-red-600' : isNearLimit ? 'border-amber-500/30 bg-amber-500/5 text-amber-600' : 'border-border/50 text-muted-foreground'}`}>
      <p className="font-medium">
        ~{usage.service_messages_this_month} mensagens de atendimento este mês
        {isOverLimit ? ' — cota grátis da Meta provavelmente esgotada' : ` · ~${usage.free_quota_remaining_estimate} grátis restantes (estimativa)`}
      </p>
      <p className="opacity-80 mt-0.5">
        A partir de 1.000/mês por número, a Meta cobra por mensagem na sua própria conta — valor aproximado, a fatura oficial é sempre da Meta.
      </p>
      {(isNearLimit || isOverLimit) && (
        <a href="/billing" className="mt-1.5 inline-flex items-center gap-1 font-medium text-brand-blue hover:underline">
          Ver planos e cotas extras de IA/campanhas →
        </a>
      )}
    </div>
  )
})()}
```

(o bloco de upsell — link condicional pra `/billing` — já vem incluído aqui: alto consumo de mensagem de serviço geralmente correlaciona com alto uso da IA qualificadora, então o gancho aponta pro que a DizPara já vende — plano maior, top-up de IA/campanhas — sem inventar cobrança nova.)

- [ ] **Step 4: Testar visualmente**

Rodar `pnpm dev`, logar como o usuário de teste, abrir Conexões com a instância Meta da org "DizPara Admin", confirmar que o bloco aparece com o número real vindo do banco.

- [ ] **Step 5: Build + commit**

```bash
pnpm build
git add src/features/settings/Connections.tsx
git commit -m "feat(whatsapp): mostra consumo aproximado de mensagens de servico e upsell em Conexoes"
```

---

## FASE C — Blindagem da conta Tech Provider

### Task C1a: RPC admin cross-org de saúde das WABAs

**Files:**
- Create: `supabase/migrations/540_admin_waba_health.sql`

- [ ] **Step 1: Migration**

```sql
-- Migration 540 — RPC admin cross-org de saude das WABAs, pro superadmin
-- ver de relance quais clientes estao em risco reputacional pro app Tech
-- Provider compartilhado da DizPara. Mesmo padrao de
-- admin_whatsapp_campaign_health() (migration 509): SECURITY DEFINER,
-- checa is_platform_admin() dentro da funcao, GRANT pra authenticated (o
-- check interno e a protecao real, nao o GRANT).
--
-- Prioriza (ORDER BY) o que exige atencao primeiro: quality_rating RED,
-- billing_status blocked/missing, depois YELLOW/limited, depois o resto.
CREATE OR REPLACE FUNCTION public.admin_waba_health()
RETURNS TABLE (
  org_id uuid,
  org_name text,
  instance_id uuid,
  instance_name text,
  quality_rating text,
  messaging_limit_tier text,
  billing_status text,
  billing_checked_at timestamptz,
  risk_rank int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    o.id,
    o.name,
    wi.id,
    wi.instance_name,
    wi.quality_rating,
    wi.messaging_limit_tier,
    wi.billing_status,
    wi.billing_checked_at,
    CASE
      WHEN wi.quality_rating = 'RED' OR wi.billing_status IN ('blocked', 'missing') THEN 0
      WHEN wi.quality_rating = 'YELLOW' OR wi.billing_status = 'limited' THEN 1
      ELSE 2
    END AS risk_rank
  FROM public.whatsapp_instances wi
  JOIN public.organizations o ON o.id = wi.org_id
  WHERE wi.provider = 'meta_official'
  ORDER BY risk_rank ASC, wi.billing_checked_at ASC NULLS FIRST;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_waba_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_waba_health() TO authenticated;
```

- [ ] **Step 2: Dry-run via SSH**

```sql
BEGIN;
\i /tmp/540_admin_waba_health.sql
SELECT has_function_privilege('anon', 'public.admin_waba_health()', 'EXECUTE') AS anon_pode,
       has_function_privilege('authenticated', 'public.admin_waba_health()', 'EXECUTE') AS auth_pode;
-- esperado: false, true (proteção real é o is_platform_admin() interno)
SELECT * FROM admin_waba_health() LIMIT 5;
ROLLBACK;
```

- [ ] **Step 3: Aplicar de verdade (com confirmação)**

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/540_admin_waba_health.sql
git commit -m "feat(admin): RPC cross-org de saude das WABAs pra blindagem do Tech Provider"
```

---

### Task C1b: Seção no painel admin consumindo a RPC

**Files:**
- Modify: `src/features/admin/AdminSystem.tsx`

- [ ] **Step 1: Ler o padrão existente**

Leia `src/features/admin/AdminSystem.tsx` nas linhas 1-135 (a interface `WhatsappCampaignHealth`, a query de `admin_whatsapp_campaign_health`, o componente que a renderiza) pra replicar exatamente o mesmo padrão de fetch (`useQuery` + `refetchInterval: REFETCH_INTERVAL_MS`) e os estados de loading/erro.

- [ ] **Step 2: Adicionar a interface e a query**

```typescript
interface WabaHealthRow {
  org_id: string
  org_name: string
  instance_id: string
  instance_name: string
  quality_rating: string | null
  messaging_limit_tier: string | null
  billing_status: string
  billing_checked_at: string | null
  risk_rank: number
}
```

```typescript
const { data: wabaHealth, isLoading: isWabaHealthLoading } = useQuery({
  queryKey: ['admin-waba-health'],
  queryFn: async () => {
    const { data, error } = await supabase.rpc('admin_waba_health' as never)
    if (error) throw error
    return (data ?? []) as WabaHealthRow[]
  },
  refetchInterval: REFETCH_INTERVAL_MS,
})
```

- [ ] **Step 3: Renderizar uma lista compacta**

Adicionar uma nova seção (mesmo padrão visual de card já usado no arquivo pras outras métricas) mostrando cada linha com badge de cor por `risk_rank`, link pra `/admin/orgs/${org_id}`:
```tsx
<div className="bg-card border rounded-2xl overflow-hidden">
  <div className="px-6 py-4 border-b">
    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Saúde das WABAs (Tech Provider)</p>
  </div>
  <div className="divide-y">
    {isWabaHealthLoading ? (
      <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
    ) : wabaHealth && wabaHealth.length > 0 ? (
      wabaHealth.map(row => (
        <a key={row.instance_id} href={`/admin/orgs/${row.org_id}`} className="px-6 py-3 flex items-center gap-4 hover:bg-muted/30">
          <span className={`h-2 w-2 rounded-full shrink-0 ${row.risk_rank === 0 ? 'bg-red-500' : row.risk_rank === 1 ? 'bg-amber-500' : 'bg-muted-foreground/30'}`} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{row.org_name} — {row.instance_name}</p>
            <p className="text-xs text-muted-foreground">
              qualidade: {row.quality_rating ?? 'desconhecida'} · tier: {row.messaging_limit_tier ?? 'desconhecido'} · pagamento: {row.billing_status}
            </p>
          </div>
        </a>
      ))
    ) : (
      <p className="px-6 py-4 text-sm text-muted-foreground">Nenhuma WABA conectada.</p>
    )}
  </div>
</div>
```

- [ ] **Step 4: Testar visualmente**

`pnpm dev`, abrir `/admin/sistema`, confirmar que a seção aparece com as WABAs reais (DizPara Admin, Josiane, joaovictor) e o `risk_rank` correto pra cada uma.

- [ ] **Step 5: Build + commit**

```bash
pnpm build
git add src/features/admin/AdminSystem.tsx
git commit -m "feat(admin): painel de saude das WABAs (blindagem Tech Provider)"
```

---

### Task C2: Freio proativo no envio (`billing_status` influencia o disparo)

**Files:**
- Modify: `supabase/functions/_shared/whatsapp-send-guard.ts` (~linhas 35-110)
- Modify: `supabase/functions/trigger-processor/index.ts` e `supabase/functions/flow-processor/index.ts` (só o `.select()` que carrega a instância, pra incluir `billing_status`)
- Modify: `supabase/functions/send-whatsapp/index.ts` (~linhas 745-757, gate inline)
- Modify: `supabase/functions/_shared/send-errors.ts`, `src/shared/types/database.ts`, `src/shared/lib/recipientErrorMeta.tsx`, `src/shared/lib/retryEligibility.ts` (só se um `error_kind` novo for necessário — ver Step 4)

- [ ] **Step 1: Estender a interface do guard**

Em `_shared/whatsapp-send-guard.ts`, adicione `billing_status` à interface:
```typescript
export interface WhatsAppGuardInstance {
  id: string
  connected_at: string | null
  risk_profile: string | null
  provider?: string | null
  quality_rating?: string | null
  messaging_limit_tier?: string | null
  // Task C2 (blindagem Tech Provider): já gravado desde a migration 532
  // (waba-health.ts) mas nunca lido no envio até agora -- só exibido.
  billing_status?: string | null
}
```

- [ ] **Step 2: Bloquear em `'blocked'`, sem tocar no resto da lógica existente**

No ramo `if (instance.provider === 'meta_official')` de `checkWhatsAppSendGuard`, logo após o check de `quality_rating === 'RED'` (linhas 79-82), adicione:
```typescript
if (instance.provider === 'meta_official') {
  if (instance.quality_rating === 'RED') {
    return { blocked: true, reason: 'qualidade RED na Meta (API oficial) -- envio bloqueado preventivamente' }
  }
  if (instance.billing_status === 'blocked') {
    return { blocked: true, reason: 'pagamento bloqueado na Meta (billing_status=blocked) -- envio bloqueado preventivamente' }
  }
  const eligibility = await checkOfficialWhatsAppEligibility(supabase, orgId)
  // ... resto sem alteração
```

- [ ] **Step 3: Atualizar os `.select()` que carregam a instância nos 2 motores**

Em `trigger-processor/index.ts` e `flow-processor/index.ts`, localize (via grep por `checkWhatsAppSendGuard(supabase, {`) a construção do objeto passado ao guard e o `.select(...)` anterior que carrega a instância. Adicionar `billing_status` à lista de colunas selecionadas e ao objeto passado:
```typescript
// no .select() da instância (adicionar billing_status à lista existente):
.select('id, connected_at, risk_profile, provider, quality_rating, messaging_limit_tier, billing_status, instance_name, phone_number_id')
// na chamada do guard (adicionar billing_status: instance.billing_status):
const guardResult = await checkWhatsAppSendGuard(supabase, {
  id: instanceId, connected_at: instance.connected_at, risk_profile: instance.risk_profile,
  provider: instance.provider, quality_rating: instance.quality_rating,
  messaging_limit_tier: instance.messaging_limit_tier, billing_status: instance.billing_status,
}, orgId)
```

- [ ] **Step 4: Espelhar no gate inline de `send-whatsapp/index.ts`, adicionando o `error_kind` novo nos 3 espelhos**

Em `_shared/send-errors.ts`, adicionar `'meta_billing_blocked'` ao union type `WhatsAppErrorKind` e ao `ERROR_KIND_LABEL` (mesmo padrão dos kinds `meta_quality_red`/`meta_org_blocked`/`meta_plan_ineligible` já existentes):
```typescript
// no union type WhatsAppErrorKind, adicionar:
| 'meta_billing_blocked'
// no ERROR_KIND_LABEL, adicionar:
meta_billing_blocked: 'Pagamento bloqueado na Meta -- envio bloqueado preventivamente',
```

Em `src/shared/types/database.ts`, adicionar `'meta_billing_blocked'` ao union type `RecipientErrorKind` (mesma lista, espelhando o de `send-errors.ts`).

Em `src/shared/lib/recipientErrorMeta.tsx`, adicionar uma entrada em `META` pra `meta_billing_blocked` (copiar a estrutura de `meta_org_blocked`: label, ícone, tom, dica de ação — ajustar o texto pra "Pagamento bloqueado na Meta").

Em `src/shared/lib/retryEligibility.ts`, adicionar `'meta_billing_blocked'` a `PERMANENT_ERROR_KINDS` (não é transitório — só resolve quando o pagamento for corrigido) e a `NOT_SAFE_FOR_BULK_RETRY_KINDS`.

Em `send-whatsapp/index.ts` (~linhas 745-757):
```typescript
let metaOfficialBlockedLegacy: { errorKind: string; errorMsg: string } | null = null
if (isMetaOfficialLegacy && instance) {
  if (instance.quality_rating === 'RED') {
    metaOfficialBlockedLegacy = { errorKind: 'meta_quality_red', errorMsg: ERROR_KIND_LABEL.meta_quality_red }
  } else if (instance.billing_status === 'blocked') {
    metaOfficialBlockedLegacy = { errorKind: 'meta_billing_blocked', errorMsg: ERROR_KIND_LABEL.meta_billing_blocked }
  } else {
    // ... resto sem alteração
```
Confirmar se `instance` (a variável já carregada nesta função) já traz `billing_status` no `.select()` — se não, adicionar a coluna.

- [ ] **Step 5: deno check vs baseline dos arquivos modificados**

Mesmo comando das tasks anteriores (`git stash push -- <arquivo>` escopado, comparar contagem de erros antes/depois), pra cada arquivo `.ts` modificado. Rodar também `pnpm build` pro lado frontend (`database.ts`/`recipientErrorMeta.tsx`/`retryEligibility.ts`).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp-send-guard.ts supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts supabase/functions/send-whatsapp/index.ts supabase/functions/_shared/send-errors.ts src/shared/types/database.ts src/shared/lib/recipientErrorMeta.tsx src/shared/lib/retryEligibility.ts
git commit -m "feat(whatsapp): billing_status bloqueia envio preventivamente (blindagem Tech Provider)"
```

*(Nota: a parte de "reduzir teto em YELLOW/perto do tier" do design original fica registrada como melhoria futura de menor urgência — o bloqueio duro em `'blocked'` é a proteção que realmente evita o app Tech Provider levar mais dano; throttle gradual em YELLOW é ganho incremental, não bloqueante.)*

---

### Task C3: Handler de restrição/ban de conta no webhook (catch-all defensivo)

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/account-update.ts`
- Create ou Modify: `supabase/functions/meta-whatsapp-webhook/account-update.test.ts`

**Contexto:** o formato exato de um payload de restrição/ban de WABA da Meta não está documentado publicamente de forma estável (confirmado nesta investigação — 2 tentativas de busca na documentação oficial não acharam o schema) e o próprio código já registra "shape ainda não visto". Em vez de tentar adivinhar nomes de campo específicos (arriscado — poderia nunca casar com o payload real), o handler passa a **capturar e alertar sobre qualquer evento `account_update` que não seja reconhecido como quality/tier** — hoje esse caso já cai no bloco de log (linhas 35-47), mas só como log passivo (`logError` com severidade `warning`). A mudança: quando isso acontecer, também **notificar o superadmin ativamente** (não só logar pra alguém eventualmente checar `/admin/sistema`), porque um evento de restrição/ban de conta é justamente o tipo de coisa que só bate esse padrão (nenhum `quality_rating`/`current_limit` reconhecido) e é crítico demais pra depender de alguém abrir o log por acaso.

- [ ] **Step 1: Antes de codar — confirmar o mecanismo real de alerta a superadmin**

Grep por `is_platform_admin` no schema (migrations) pra confirmar qual coluna/tabela define quem é superadmin (a função `is_platform_admin()` já existe e é usada nas migrations 509/540 deste plano — ler sua definição via `pg_get_functiondef('is_platform_admin')` no servidor, ou achar a migration que a criou) antes de escrever a query de quem notificar no Step 3. Não assumir o nome de coluna sem confirmar.

- [ ] **Step 2: Ler o bloco atual (linhas 32-47) e confirmar que não mudou**

```typescript
export async function handleAccountUpdate(supabase: any, wabaId: string, value: Record<string, unknown>): Promise<void> {
  const qualityRating = (value as { current_limit?: string; quality_rating?: string }).quality_rating ?? null
  const messagingLimitTier = (value as { current_limit?: string }).current_limit ?? null
  if (!qualityRating && !messagingLimitTier) {
    const payloadPreview = JSON.stringify(value).slice(0, 500)
    console.warn('[meta-whatsapp-webhook] account_update recebido sem quality_rating/current_limit reconhecível -- payload real:', payloadPreview)
    await logError(supabase, {
      functionName: 'meta-whatsapp-webhook/account-update',
      error: new Error('account_update sem quality_rating/current_limit reconhecível'),
      context: { wabaId, payload: payloadPreview },
      severity: 'warning',
    })
    return
  }
```

- [ ] **Step 3: Adicionar o alerta ativo ao superadmin, preservando o log existente**

Substituir o bloco acima por:
```typescript
export async function handleAccountUpdate(supabase: any, wabaId: string, value: Record<string, unknown>): Promise<void> {
  const qualityRating = (value as { current_limit?: string; quality_rating?: string }).quality_rating ?? null
  const messagingLimitTier = (value as { current_limit?: string }).current_limit ?? null
  if (!qualityRating && !messagingLimitTier) {
    // Blindagem Tech Provider (2026-09-30): esse é exatamente o formato que
    // um evento de RESTRIÇÃO/BAN de conta teria (não é quality/tier
    // reconhecido) -- o shape exato de ban/restrição da Meta nunca foi
    // observado neste projeto (não documentado publicamente de forma
    // estável), então em vez de tentar casar campos específicos que
    // poderiam nunca bater, tratamos QUALQUER account_update não
    // reconhecido como potencial restrição e alertamos o superadmin ativo
    // (não só um log passivo que dependeria de alguém abrir /admin/sistema
    // por acaso -- risco alto demais pra conta Tech Provider compartilhada).
    const payloadPreview = JSON.stringify(value).slice(0, 500)
    console.warn('[meta-whatsapp-webhook] account_update recebido sem quality_rating/current_limit reconhecível -- payload real:', payloadPreview)
    await logError(supabase, {
      functionName: 'meta-whatsapp-webhook/account-update',
      error: new Error('account_update sem quality_rating/current_limit reconhecível -- possível restrição/ban de conta'),
      context: { wabaId, payload: payloadPreview },
      severity: 'warning',
    })
    await notifyPlatformAdminsOfUnrecognizedAccountEvent(supabase, wabaId, payloadPreview)
    return
  }
```

- [ ] **Step 4: Implementar `notifyPlatformAdminsOfUnrecognizedAccountEvent`**

Adicionar no final do arquivo `account-update.ts`, usando a coluna/valor de superadmin CONFIRMADOS no Step 1 (o código abaixo assume `profiles.role = 'platform_admin'`, mesmo nome já usado como conceito nas migrations 509/540 — ajustar se o Step 1 revelar um nome diferente):
```typescript
// Alerta os superadmins da plataforma (não uma org específica -- este
// evento é WABA-wide e pode nem resolver pra uma org, ver o `return` no
// bloco de resolução de instância acima).
async function notifyPlatformAdminsOfUnrecognizedAccountEvent(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  wabaId: string,
  payloadPreview: string,
): Promise<void> {
  const { data: admins, error: adminsError } = await supabase
    .from('profiles')
    .select('id, org_id')
    .eq('role', 'platform_admin')
  if (adminsError) {
    console.error('[meta-whatsapp-webhook][account-update] falha ao buscar platform_admins pra alerta:', adminsError.message)
    return
  }
  for (const admin of admins ?? []) {
    const { error: notifErr } = await supabase.from('notifications').insert({
      org_id: admin.org_id,
      title: '🚨 Evento de conta não reconhecido da Meta — possível restrição/ban de WABA',
      body: `WABA ${wabaId} recebeu um account_update sem quality_rating/current_limit reconhecível — pode ser uma restrição ou banimento de conta. Payload: ${payloadPreview}`,
      type: 'error',
      link: '/admin/sistema',
      category: 'meta_account_restriction_alert',
    })
    if (notifErr) console.error('[meta-whatsapp-webhook][account-update] falha ao notificar platform_admin:', notifErr.message)
  }
}
```

- [ ] **Step 5: Teste**

Adicionar em `account-update.test.ts` (ler o arquivo existente primeiro pra seguir o mesmo padrão de mock de `supabase`/`logError`) um caso que simula `value = { random_field: 'xyz' }` (sem `quality_rating`/`current_limit`) e confirma que `notifications` recebe um insert com `category: 'meta_account_restriction_alert'` pra cada platform_admin mockado.

- [ ] **Step 6: deno check vs baseline**

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/account-update.ts supabase/functions/meta-whatsapp-webhook/account-update.test.ts
git commit -m "feat(whatsapp): alerta ativo ao superadmin em evento de conta nao reconhecido (possivel ban)"
```

---

## Regressão final e deploy (Fase A+B+C, após Bloco H já em produção)

- [ ] **Task Final 1**: `pnpm build` + `pnpm vitest run` limpos.
- [ ] **Task Final 2**: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions` comparado ao baseline documentado da sessão.
- [ ] **Task Final 3**: pedir confirmação explícita do usuário, deploy backend (Edge Functions modificadas: `_shared/whatsapp-send-guard.ts`, `trigger-processor`, `flow-processor`, `send-whatsapp`, `meta-whatsapp-webhook/account-update.ts`, `_shared/send-errors.ts`, `_shared/whatsapp/record-outbound.ts`) via SSH com backup + boot-health-check de todas.
- [ ] **Task Final 4**: pedir confirmação, `git push` + deploy de frontend via Easypanel, verificar por string literal real nos chunks (`AdminSystem`, `Connections`) + confirmação de imagem/container nova.
- [ ] **Task Final 5**: verificação ao vivo na org "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`): abrir Conexões e ver o painel de consumo (Task B1); abrir `/admin/sistema` e ver o painel de saúde das WABAs (Task C1b); confirmar que os números batem com o banco.
- [ ] **Task Final 6**: atualizar `CLAUDE.md`/memória do projeto registrando a mudança de cobrança da Meta e o que foi feito (convenção já estabelecida na sessão — `feedback_update_docs_after_findings`).

---

## Fora de escopo (registrado, decisão do usuário)

- Virar pagador consolidado na Meta e revender mensagem com markup — mudança operacional/fiscal grande, só faz sentido se o modelo de billing mudar (hoje cada cliente paga a Meta direto).
- Warmup/ramp-up próprio pro canal oficial — a Meta já controla via `messaging_limit_tier`.
- Cota grátis autoritativa/reconciliação com a fatura real da Meta — nosso contador (Task A2/A3) é aproximado por design; a Meta é a fonte de verdade.
- Throttle gradual em `quality_rating='YELLOW'` e perto do teto do tier (só o bloqueio duro em `billing_status='blocked'` entrou no escopo da Task C2) — registrado como melhoria futura.
- Conectar `computeMetaCostEstimate` (Task A4) ao wizard de campanha de fato (`MetaCostEstimate.tsx`/`WindowSplitSummary.tsx`) usando `freeQuotaRemaining` real — a função fica pronta, a integração fica como fast-follow.
