# Anti-abuso no Cancelamento de Assinatura — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development para executar tarefa a tarefa.

**Goal:** Impedir que uma org extraia reembolso proporcional repetidamente (assinar→cancelar→assinar→cancelar) ou drene toda a cota do plano e cancele em seguida recebendo quase o valor total de volta, sem nunca bloquear o cancelamento em si.

**Architecture:** `cancel-subscription/index.ts` passa a checar reincidência (histórico em nova tabela `subscription_refunds`, por org OU por fingerprint de cartão) e uma janela mínima de 2 dias antes de decidir SE reembolsa; quando reembolsa, o valor passa a ser `MIN(fração de tempo restante, fração de cota não usada)` em vez de só tempo. Reincidentes têm o cancelamento agendado pro fim do ciclo (`cancel_at_period_end`) em vez de imediato — sem tocar em nenhum webhook novo, o fluxo de fim-de-ciclo já existe e já funciona. Painel admin ganha visibilidade (histórico + banner + botão de exceção manual).

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), Stripe SDK, React/TS (Vite), Postgres (migration manual via SSH).

## Global Constraints

- **Nunca bloquear o cancelamento em si** — só o valor/momento do reembolso muda. Isso vale pra TODAS as tasks de backend: qualquer branch de erro deve deixar o usuário cancelar (mesmo que sem reembolso), nunca travar com erro 500 e a assinatura intacta sem explicação.
- **Reincidência é vitalícia** — nunca resetar `subscription_refunds` nem tratar por janela de tempo. Não implementar nenhum mecanismo de expiração desse histórico.
- **Sem alerta por e-mail pro superadmin** — decisão explícita do usuário, revertendo uma proposta anterior. Só log de auditoria (`log_org_event`) + banner na tela da própria org no painel admin (Task 8). Não adicionar nenhum novo tipo de e-mail transacional pra isso.
- **`leads_used`/`whatsapp_campaigns_used` já são contadores do ciclo atual** — não fazer nenhum cálculo de "uso desde X data", ler o valor atual da coluna já é o uso do ciclo vigente.
- **Campanhas de e-mail e cota semanal de IA ficam fora da fórmula de uso** — só leads e campanhas de WhatsApp entram no `max()` da fórmula.
- **Deploy manual via SSH, nunca `supabase db push`/`supabase functions deploy`** — migration via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres` com `BEGIN; SET ROLE postgres; ...; COMMIT;`; Edge Functions via SFTP pra `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome>/index.ts` + `docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions`; frontend via git push + clique manual em "Implantar" no Easypanel (`dizpara-front`, autoDeploy desligado). Migration SEMPRE antes das Edge Functions que a usam.
- **Dinheiro real via Stripe** — qualquer task que toque `cancel-subscription`/reembolso passa por security-reviewer antes de ser considerada concluída.
- **Verificação funcional real em cada task** (pedido explícito do usuário) — cada task tem um passo de verificação que exercita o comportamento (query SQL de sanidade, chamada real à function, ou teste manual no app), não só "rode o build".

---

## File Structure

- **Criar:** `supabase/migrations/280_subscription_cancellation_anti_abuse.sql` — tabela `subscription_refunds`, coluna `organizations.refund_exceptions_granted`, colunas `subscriptions.last_cancel_refund_amount_cents`/`last_cancel_refund_reason`.
- **Modificar:** `supabase/functions/cancel-subscription/index.ts` — reescrita completa (regras de reincidência/janela/fórmula + ação de reativação).
- **Modificar:** `supabase/functions/_shared/transactional-templates.ts` — `cancellationTemplate` ganha `refundAmountBrl`/`refundReason`.
- **Modificar:** `supabase/functions/send-transactional-email/index.ts` — repassa `refund_amount_brl`/`refund_reason` pro template.
- **Modificar:** `supabase/functions/stripe-webhook/index.ts` — lê `last_cancel_refund_amount_cents`/`last_cancel_refund_reason` da subscription antes de disparar o e-mail de cancelamento.
- **Modificar:** `supabase/functions/admin-actions/index.ts` — novas actions `grant_refund_exception` (mutação, audit-logada) e `get_org_refund_history` (leitura).
- **Modificar:** `src/types/database.ts` — novo `AdminAction` `'grant_refund_exception'`.
- **Modificar:** `src/pages/admin/AdminAudit.tsx` — label pra `grant_refund_exception`.
- **Modificar:** `src/pages/admin/AdminOrgDetail.tsx` — seção "Histórico de reembolsos", botão "Conceder reembolso extra", banner de alerta na tela da org.
- **Modificar:** `src/pages/Billing.tsx` — mensagens por `reason`, botão "Reativar assinatura", `estimatedRefund` passa a considerar cota usada.

---

## Task 1: Migration — tabela de histórico + colunas novas

**Files:**
- Create: `supabase/migrations/280_subscription_cancellation_anti_abuse.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- ═══════════════════════════════════════════════════════════════════════════════
-- Anti-abuso no cancelamento de assinatura
--
-- Histórico de reembolsos proporcionais REALMENTE EMITIDOS (não um contador —
-- permite auditoria completa e checagem cruzada por cartão, não só por org).
-- Alimenta a regra de reincidência vitalícia em cancel-subscription/index.ts:
-- 1ª vez sempre livre, da 2ª em diante (por org OU por cartão) o cancelamento
-- passa a ser agendado pro fim do ciclo, sem reembolso.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.subscription_refunds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  stripe_customer_id  text NOT NULL,
  card_fingerprint    text,
  refund_amount_cents int NOT NULL CHECK (refund_amount_cents > 0),
  stripe_refund_id    text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS subscription_refunds_org_id_idx
  ON public.subscription_refunds (org_id);
CREATE INDEX IF NOT EXISTS subscription_refunds_card_fingerprint_idx
  ON public.subscription_refunds (card_fingerprint) WHERE card_fingerprint IS NOT NULL;

ALTER TABLE public.subscription_refunds ENABLE ROW LEVEL SECURITY;
-- Sem policies — só service_role (que ignora RLS) lê/escreve. O painel admin
-- lê via Edge Function (get_org_refund_history, migration deste plano), nunca
-- direto pelo cliente. Nenhuma policy = nenhum acesso via anon/authenticated.

-- Quantos "passes extras" o superadmin já concedeu (gesto de suporte). A regra
-- final em cancel-subscription é: reincidente = já tem >= 1 + este valor
-- reembolsos registrados (por org ou por cartão).
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS refund_exceptions_granted int NOT NULL DEFAULT 0;

-- Guarda o resultado do último cancelamento processado, pra o webhook
-- customer.subscription.deleted (que dispara o e-mail de cancelamento, às
-- vezes dias depois no caso de cancelamento agendado) saber o que aconteceu
-- sem precisar duplicar a lógica de decisão.
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS last_cancel_refund_amount_cents int,
  ADD COLUMN IF NOT EXISTS last_cancel_refund_reason text;
```

- [ ] **Step 2: Aplicar no banco de produção via SSH**

Fora do código do app — vai pro passo de deploy (Task 10). Por agora, só valida a sintaxe localmente se tiver `psql` disponível, ou revise visualmente: sem `DROP`, sem `NOT NULL` sem `DEFAULT` em coluna nova de tabela já populada (a única tabela existente alterada é `organizations`/`subscriptions`, ambas ganham colunas com `DEFAULT`/nullable — seguro pra rodar em tabela com dados).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/280_subscription_cancellation_anti_abuse.sql
git commit -m "feat(billing): migration de anti-abuso no cancelamento de assinatura"
```

---

## Task 2: `cancel-subscription/index.ts` — regras de reincidência, janela e fórmula

**Files:**
- Modify: `supabase/functions/cancel-subscription/index.ts` (reescrita completa do arquivo)

**Interfaces:**
- Consome: tabela `subscription_refunds`, colunas `organizations.refund_exceptions_granted`/`leads_used`/`leads_limit`/`whatsapp_campaigns_used`/`whatsapp_campaign_limit`, colunas `subscriptions.last_cancel_refund_amount_cents`/`last_cancel_refund_reason` (Task 1).
- Produz: resposta JSON com novo campo `reason: 'reincident' | 'minimum_window' | 'no_refund_due' | null` e (só no caso reincidente) `scheduled: true, cancel_at: <ISO date>` — consumido por `Billing.tsx` (Task 9).

- [ ] **Step 1: Substituir o conteúdo completo do arquivo**

```typescript
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsApp } from '../_shared/cors.ts'

// Deve permanecer em sync com migration 134 / plan_leads_limit() SQL.
const PLAN_LIMITS: Record<string, number> = {
  basico:   200,
  inicial:  450,
  pro:      1300,
  business: 15000,
}

// Janela mínima sem reembolso, contada do início do ciclo atual (migration
// 280). Cancela normalmente, só não reembolsa — cobre o golpe de "assinar,
// drenar tudo em 1 dia, cancelar" mesmo se a fórmula de uso tiver algum
// edge case (camada de segurança bruta, independente de leitura de cota).
const MIN_WINDOW_DAYS = 2

Deno.serve(async (req) => {
  const cors = corsApp(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: cors })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Valida o JWT do usuário e busca o org_id
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (!profile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas administradores podem gerenciar a assinatura' }, 403)
  }

  // Ação: 'cancel' (padrão, corpo vazio como sempre foi) ou 'reactivate'
  // (desfaz um cancelamento agendado pro fim do ciclo — ver Task 3 do plano).
  let requestedAction: 'cancel' | 'reactivate' = 'cancel'
  try {
    const body = await req.json()
    if (body?.action === 'reactivate') requestedAction = 'reactivate'
  } catch {
    // corpo vazio — mantém 'cancel', comportamento padrão de sempre
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, stripe_customer_id, status, current_period_end, cancel_at_period_end')
    .eq('org_id', profile.org_id)
    .single()

  if (!subscription?.stripe_subscription_id) {
    return json({ error: 'Nenhuma assinatura ativa encontrada' }, 400)
  }

  // ── Ação: reativar cancelamento agendado ─────────────────────────────────
  if (requestedAction === 'reactivate') {
    if (!subscription.cancel_at_period_end) {
      return json({ error: 'Não há cancelamento agendado pra desfazer' }, 400)
    }
    if (subscription.stripe_subscription_id.startsWith('admin_trial_') ||
        subscription.stripe_subscription_id.startsWith('admin_grant_')) {
      return json({ error: 'Assinaturas concedidas pelo suporte não têm cancelamento agendado' }, 400)
    }
    try {
      const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
      await stripe.subscriptions.update(subscription.stripe_subscription_id, { cancel_at_period_end: false })
    } catch (err) {
      console.error('[cancel-subscription] erro ao reativar:', err)
      return json({ error: 'Erro ao reativar assinatura. Tente novamente.' }, 500)
    }
    await supabase.from('subscriptions')
      .update({ cancel_at_period_end: false })
      .eq('org_id', profile.org_id)
    await supabase.rpc('log_org_event', {
      p_org_id:      profile.org_id,
      p_actor_id:    user.id,
      p_event_type:  'subscription_reactivated',
      p_entity_name: 'Assinatura',
      p_metadata:    {},
    })
    return json({ reactivated: true })
  }

  // ── Ação: cancelar (padrão) ───────────────────────────────────────────────

  // Já agendado pra cancelar no fim do ciclo (reincidente que clicou de novo
  // em "cancelar") — responde com o estado atual sem chamar o Stripe outra vez.
  if (subscription.cancel_at_period_end) {
    return json({
      canceled: false,
      scheduled: true,
      cancel_at: subscription.current_period_end,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: subscription.current_period_end
        ? Math.max(0, Math.ceil((new Date(subscription.current_period_end).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
        : 0,
      reason: 'reincident',
    })
  }

  if (subscription.status === 'canceled' || subscription.status === 'canceling') {
    return json({ error: 'Assinatura já cancelada ou cancelamento em andamento' }, 400)
  }

  // Admin trials/grants usam sentinelas 'admin_trial_*'/'admin_grant_*' —
  // não existem no Stripe. Não há reembolso; apenas atualiza o banco.
  if (subscription.stripe_subscription_id.startsWith('admin_trial_') ||
      subscription.stripe_subscription_id.startsWith('admin_grant_')) {
    await supabase.from('subscriptions').update({
      status: 'canceled',
      grace_period_end: null,
      cancel_at_period_end: false,
    }).eq('org_id', profile.org_id)

    await supabase.from('organizations').update({
      plan: 'basico',
      leads_limit: PLAN_LIMITS['basico'],
    }).eq('id', profile.org_id)

    return json({
      canceled: true,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: 0,
      reason: null,
    })
  }

  // Salva o status original para restaurar em caso de erro (evita reverter para
  // 'active' quando o status original era 'past_due', 'unpaid', etc.)
  const originalStatus = subscription.status

  // Marcar como "canceling" atomicamente antes de chamar o Stripe.
  // Previne que duas requisições simultâneas emitam dois reembolsos E que a
  // checagem de reincidência (abaixo) corra 2x em paralelo pra mesma org antes
  // de qualquer uma escrever em subscription_refunds — o lock cobre as duas.
  // canceling_since permite roubar locks expirados (crash após adquirir o lock).
  const lockNow = new Date().toISOString()
  const { count: freshLockCount } = await supabase
    .from('subscriptions')
    .update({ status: 'canceling', canceling_since: lockNow } as Record<string, unknown>)
    .eq('org_id', profile.org_id)
    .not('status', 'in', '("canceled","canceling")')
    .select('*', { count: 'exact', head: true })

  if (!freshLockCount || freshLockCount === 0) {
    // Tenta roubar lock expirado (> 10 min — indica crash anterior que nunca liberou)
    const staleThreshold = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const { count: staleLockCount } = await supabase
      .from('subscriptions')
      .update({ status: 'canceling', canceling_since: lockNow } as Record<string, unknown>)
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
      .lt('canceling_since', staleThreshold)
      .select('*', { count: 'exact', head: true })

    if (!staleLockCount || staleLockCount === 0) {
      return json({ error: 'Cancelamento já está em andamento. Aguarde.' }, 409)
    }
  }

  // Busca a subscription no Stripe para obter o período, último pagamento e o
  // método de pagamento (pra fingerprint do cartão — regra de reincidência).
  // CRÍTICO: Qualquer falha aqui reverteria o lock 'canceling' sem este
  // try-catch, deixando a org permanentemente bloqueada.
  let stripeSub: Stripe.Subscription & {
    latest_invoice?: (Stripe.Invoice & {
      payment_intent: (Stripe.PaymentIntent & { payment_method: Stripe.PaymentMethod | null }) | null
    }) | null
  }
  let stripe: Stripe
  try {
    stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
    stripeSub = await stripe.subscriptions.retrieve(subscription.stripe_subscription_id, {
      expand: ['latest_invoice.payment_intent.payment_method'],
    }) as typeof stripeSub
  } catch (retrieveErr) {
    await supabase.from('subscriptions')
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao buscar subscription no Stripe — lock revertido:', retrieveErr)
    return json({ error: 'Erro ao acessar dados de pagamento. Tente novamente.' }, 500)
  }

  const periodStart = stripeSub.current_period_start * 1000
  const periodEnd = stripeSub.current_period_end * 1000
  const now = Date.now()

  const totalMs = periodEnd - periodStart
  const remainingMs = Math.max(0, periodEnd - now)
  const timeFraction = totalMs > 0 ? remainingMs / totalMs : 0

  const latestInvoice = stripeSub.latest_invoice
  const amountPaid = latestInvoice?.amount_paid ?? 0
  const paymentIntentId = latestInvoice?.payment_intent?.id ?? null
  const paymentMethod = latestInvoice?.payment_intent?.payment_method ?? null
  const cardFingerprint = paymentMethod?.type === 'card' ? (paymentMethod.card?.fingerprint ?? null) : null

  // ── Regra 1: reincidência (vitalícia, por org OU por cartão) ─────────────
  const { count: orgRefundCount } = await supabase
    .from('subscription_refunds')
    .select('*', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)

  let cardRefundCount = 0
  if (cardFingerprint) {
    const { count } = await supabase
      .from('subscription_refunds')
      .select('*', { count: 'exact', head: true })
      .eq('card_fingerprint', cardFingerprint)
    cardRefundCount = count ?? 0
  }
  const priorRefundCount = Math.max(orgRefundCount ?? 0, cardRefundCount)

  const { data: orgRow } = await supabase
    .from('organizations')
    .select('refund_exceptions_granted, leads_used, leads_limit, whatsapp_campaigns_used, whatsapp_campaign_limit')
    .eq('id', profile.org_id)
    .single()

  const allowedFreeRefunds = 1 + (orgRow?.refund_exceptions_granted ?? 0)
  const isReincident = priorRefundCount >= allowedFreeRefunds

  if (isReincident) {
    try {
      await stripe.subscriptions.update(subscription.stripe_subscription_id, { cancel_at_period_end: true })
    } catch (updateErr) {
      await supabase.from('subscriptions')
        .update({ status: originalStatus })
        .eq('org_id', profile.org_id)
        .eq('status', 'canceling')
      console.error('[cancel-subscription] erro ao agendar cancelamento (reincidente) — lock revertido:', updateErr)
      return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
    }

    await supabase.from('subscriptions').update({
      status: originalStatus,
      cancel_at_period_end: true,
      last_cancel_refund_amount_cents: 0,
      last_cancel_refund_reason: 'reincident',
    }).eq('org_id', profile.org_id)

    await supabase.rpc('log_org_event', {
      p_org_id:      profile.org_id,
      p_actor_id:    user.id,
      p_event_type:  'subscription_cancel_requested',
      p_entity_name: 'Assinatura',
      p_metadata:    { reason: 'reincident', refund_amount_cents: 0, prior_refund_count: priorRefundCount },
    })

    return json({
      canceled: false,
      scheduled: true,
      cancel_at: new Date(periodEnd).toISOString(),
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
      reason: 'reincident',
    })
  }

  // ── Regra 2: janela mínima de 2 dias ──────────────────────────────────────
  const daysSinceCycleStart = (now - periodStart) / (1000 * 60 * 60 * 24)
  const withinMinWindow = daysSinceCycleStart < MIN_WINDOW_DAYS

  // ── Regra 3: fórmula tempo × uso — o que for mais restritivo (só fora da janela) ──
  let finalFraction = 0
  if (!withinMinWindow) {
    const leadsLimit = orgRow?.leads_limit ?? 0
    const leadsUsed = orgRow?.leads_used ?? 0
    const waLimit = orgRow?.whatsapp_campaign_limit ?? 0
    const waUsed = orgRow?.whatsapp_campaigns_used ?? 0
    const leadsFraction = leadsLimit > 0 ? leadsUsed / leadsLimit : 0
    const waFraction = waLimit > 0 ? waUsed / waLimit : 0
    const usageFraction = Math.max(leadsFraction, waFraction)
    const quotaAvailFraction = Math.max(0, 1 - usageFraction)
    finalFraction = Math.min(timeFraction, quotaAvailFraction)
  }

  const refundAmountCents = Math.round(amountPaid * finalFraction)

  // ── Passo 1: cancela no Stripe (operação crítica, reversível se falhar) ──────
  try {
    await stripe.subscriptions.cancel(subscription.stripe_subscription_id)
  } catch (cancelErr) {
    await supabase.from('subscriptions')
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao cancelar no Stripe — lock revertido:', cancelErr)
    return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
  }

  // ── Passo 2: emite reembolso (best-effort — não reverte o cancel) ──────────
  let refundId: string | null = null
  if (refundAmountCents > 0 && paymentIntentId) {
    try {
      const existingRefunds = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 1 })
      if (existingRefunds.data.length > 0) {
        refundId = existingRefunds.data[0].id
      } else {
        const refund = await stripe.refunds.create(
          { payment_intent: paymentIntentId, amount: refundAmountCents, reason: 'requested_by_customer' },
          { idempotencyKey: `refund-${paymentIntentId}-${stripeSub.current_period_start}` },
        )
        refundId = refund.id
      }
    } catch (refundErr) {
      console.error('[cancel-subscription] reembolso falhou após cancelamento confirmado:', refundErr)
    }
  } else if (refundAmountCents > 0 && !paymentIntentId) {
    console.warn('[cancel-subscription] reembolso calculado mas paymentIntentId ausente', {
      org_id: profile.org_id,
      refundAmountCents,
      stripe_subscription_id: subscription.stripe_subscription_id,
    })
  }

  const processedRefundCents = refundId ? refundAmountCents : 0
  const finalReason: 'minimum_window' | 'no_refund_due' | null =
    withinMinWindow ? 'minimum_window' : (processedRefundCents === 0 ? 'no_refund_due' : null)

  if (processedRefundCents > 0 && refundId) {
    await supabase.from('subscription_refunds').insert({
      org_id: profile.org_id,
      stripe_customer_id: subscription.stripe_customer_id,
      card_fingerprint: cardFingerprint,
      refund_amount_cents: processedRefundCents,
      stripe_refund_id: refundId,
    })
  }

  // O webhook customer.subscription.deleted vai atualizar o banco automaticamente,
  // mas atualizamos o status aqui também para resposta imediata no frontend
  await supabase.from('subscriptions').update({
    status: 'canceled',
    grace_period_end: null,
    cancel_at_period_end: false,
    last_cancel_refund_amount_cents: processedRefundCents,
    last_cancel_refund_reason: finalReason,
  }).eq('org_id', profile.org_id)

  await supabase.from('organizations').update({
    plan: 'basico',
    leads_limit: PLAN_LIMITS['basico'],
  }).eq('id', profile.org_id)

  await supabase.rpc('log_org_event', {
    p_org_id:      profile.org_id,
    p_actor_id:    user.id,
    p_event_type:  'subscription_cancel_requested',
    p_entity_name: 'Assinatura',
    p_metadata:    { reason: finalReason, refund_amount_cents: processedRefundCents, prior_refund_count: priorRefundCount },
  })

  return json({
    canceled: true,
    refund_amount_cents: processedRefundCents,
    refund_amount_brl: processedRefundCents / 100,
    refund_id: refundId,
    days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
    reason: finalReason,
  })
})
```

- [ ] **Step 2: Verificar sintaxe/tipos**

Run: `deno check --no-lock supabase/functions/cancel-subscription/index.ts`
Expected: nenhum erro novo (baseline antes desta task: rode o mesmo comando ANTES de editar e anote a contagem de erros pra comparar — este arquivo hoje deve compilar limpo, então o esperado é 0 erros depois também).

- [ ] **Step 3: Verificação funcional — simular a fórmula com números reais**

Depois de aplicada a migration 280 (Task 1) em produção, na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, via SSH:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "
SELECT leads_used, leads_limit, whatsapp_campaigns_used, whatsapp_campaign_limit, refund_exceptions_granted
FROM organizations WHERE id = '1ebf2337-4e4e-4180-839b-3da2a7218f77';
SELECT count(*) FROM subscription_refunds WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77';
"
```

Confirme que a query roda sem erro (colunas existem) e que a contagem de `subscription_refunds` pra essa org é `0` antes de qualquer teste de cancelamento real.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/cancel-subscription/index.ts
git commit -m "feat(billing): reincidencia, janela minima e formula tempo+uso no cancelamento"
```

---

## Task 3: `_shared/transactional-templates.ts` — `cancellationTemplate` com resultado do reembolso

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts`

**Interfaces:**
- Consome: nada novo.
- Produz: `cancellationTemplate(opts: { userName, plan, refundAmountBrl?, refundReason? })` — consumido por `send-transactional-email/index.ts` (Task 4).

- [ ] **Step 1: Substituir a função `cancellationTemplate` inteira**

Localizar o bloco atual (comentário `// ─── 3. CANCELAMENTO ────`) e substituir por:

```typescript
// ─── 3. CANCELAMENTO ────────────────────────────────────────────────
export function cancellationTemplate(opts: {
  userName: string
  plan: string
  refundAmountBrl?: number
  refundReason?: 'reincident' | 'minimum_window' | 'no_refund_due' | null
}): { subject: string; html: string } {
  const planLabel = PLAN_LABELS[opts.plan] ?? opts.plan
  const refundAmountBrl = opts.refundAmountBrl ?? 0
  const hasRefund = refundAmountBrl > 0

  const noRefundText = opts.refundReason === 'reincident'
    ? 'Sem reembolso proporcional nesta assinatura — o reembolso proporcional já foi utilizado anteriormente nesta conta.'
    : opts.refundReason === 'minimum_window'
      ? 'Sem reembolso proporcional — cancelamento dentro dos primeiros dias do ciclo atual.'
      : 'Sem reembolso proporcional neste ciclo.'

  const refundBlockHtml = hasRefund
    ? `<p style="margin:0;color:#166534;font-size:16px;font-weight:800">Reembolso proporcional: R$ ${refundAmountBrl.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</p>
       <p style="margin:4px 0 0;color:#15803d;font-size:12px">Creditado no seu cartão em até 5 dias úteis.</p>`
    : `<p style="margin:0;color:#92400e;font-size:13px">${noRefundText}</p>`

  const body = `
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 20px;font-size:15px">
      Olá <strong>${escapeHtml(opts.userName)}</strong>. Confirmamos o cancelamento da sua assinatura do plano <strong>${planLabel}</strong>. Seu acesso aos recursos pagos foi encerrado.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:${hasRefund ? '#f0fdf4' : '#fef3c7'};border:1px solid ${hasRefund ? '#bbf7d0' : '#fde68a'};border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        ${refundBlockHtml}
      </td></tr>
    </table>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;margin:0 0 24px">
      <tr><td style="padding:18px 22px">
        <p style="margin:0;color:#b42318;font-size:14px;font-weight:700">O que acontece agora</p>
        <ul style="color:#7f1d1d;line-height:1.7;margin:8px 0 0;padding-left:20px;font-size:13px">
          <li>Sua conta continua existindo — leads capturados ficam preservados</li>
          <li>Campanhas em andamento foram pausadas automaticamente</li>
          <li>Você pode reativar a qualquer momento sem perder seus dados</li>
        </ul>
      </td></tr>
    </table>
    <p style="color:#3f3f46;line-height:1.6;margin:0 0 8px;font-size:14px">
      Cancelou sem querer? Ou quer voltar com outro plano? É só assinar novamente — tudo retorna como estava.
    </p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">
      Sentiremos sua falta. Se quiser nos contar o que poderia melhorar, responda este e-mail — leio cada resposta.
    </p>
  `

  return {
    subject: `Assinatura cancelada — DizPara`,
    html: wrap({
      preheader: `Confirmamos o cancelamento do seu plano ${planLabel}. Você pode reativar quando quiser.`,
      heading: `Assinatura cancelada`,
      bodyHtml: body,
      ctaLabel: 'Reativar minha conta',
      ctaUrl: `${APP_URL}/billing`,
      accent: 'red',
    }),
  }
}
```

- [ ] **Step 2: Verificar sintaxe**

Run: `deno check --no-lock supabase/functions/_shared/transactional-templates.ts`
Expected: 0 erros (baseline conhecido deste arquivo nesta sessão é 0).

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/_shared/transactional-templates.ts
git commit -m "feat(billing): cancellationTemplate mostra resultado do reembolso"
```

---

## Task 4: `send-transactional-email/index.ts` — repassar `refund_amount_brl`/`refund_reason`

**Files:**
- Modify: `supabase/functions/send-transactional-email/index.ts`

**Interfaces:**
- Consome: `cancellationTemplate` com a nova assinatura (Task 3).
- Produz: `Payload.refund_amount_brl?: number`, `Payload.refund_reason?: string | null` — consumido por `stripe-webhook/index.ts` (Task 5).

- [ ] **Step 1: Adicionar os dois campos na interface `Payload`**

Localizar o bloco `interface Payload { ... }` e adicionar, junto aos campos "Cleanup warning specific"/"Plan change specific" já existentes:

```typescript
  // Cancellation specific
  refund_amount_brl?: number
  refund_reason?: string | null
```

- [ ] **Step 2: Atualizar o `case 'cancellation':`**

Trocar:

```typescript
    case 'cancellation':
      rendered = cancellationTemplate({ userName, plan })
      break
```

por:

```typescript
    case 'cancellation':
      rendered = cancellationTemplate({
        userName, plan,
        refundAmountBrl: body.refund_amount_brl,
        refundReason: (body.refund_reason as 'reincident' | 'minimum_window' | 'no_refund_due' | null) ?? null,
      })
      break
```

- [ ] **Step 3: Verificar sintaxe**

Run: `deno check --no-lock supabase/functions/send-transactional-email/index.ts`
Expected: mesma contagem de erros que a baseline já registrada nesta sessão pra este arquivo (8 erros pré-existentes, não relacionados — confirme que não subiu pra 9+).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/send-transactional-email/index.ts
git commit -m "feat(billing): repassa resultado do reembolso pro template de cancelamento"
```

---

## Task 5: `stripe-webhook/index.ts` — ler o resultado do reembolso antes de enviar o e-mail

**Files:**
- Modify: `supabase/functions/stripe-webhook/index.ts:645-680` (case `customer.subscription.deleted`)

**Interfaces:**
- Consome: `subscriptions.last_cancel_refund_amount_cents`/`last_cancel_refund_reason` (Task 1), `send-transactional-email` com os novos campos (Task 4).

- [ ] **Step 1: Atualizar o SELECT e a chamada de e-mail**

Trocar:

```typescript
      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id, plan')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break
```

por:

```typescript
      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id, plan, last_cancel_refund_amount_cents, last_cancel_refund_reason')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break
```

E trocar:

```typescript
      // Email de cancelamento confirmado
      await sendTransactionalEmail('cancellation', {
        org_id: existing.org_id,
        plan: canceledPlan,
      })
```

por:

```typescript
      // Email de cancelamento confirmado — inclui o resultado do reembolso
      // decidido em cancel-subscription (imediato) ou no momento em que o
      // ciclo agendado (reincidente) finalmente chegou ao fim.
      await sendTransactionalEmail('cancellation', {
        org_id: existing.org_id,
        plan: canceledPlan,
        refund_amount_brl: (existing.last_cancel_refund_amount_cents ?? 0) / 100,
        refund_reason: existing.last_cancel_refund_reason ?? null,
      })
```

- [ ] **Step 2: Verificar sintaxe**

Run: `deno check --no-lock supabase/functions/stripe-webhook/index.ts`
Expected: mesma contagem de erros da baseline já registrada nesta sessão pra este arquivo (5 erros pré-existentes, não relacionados — confirme que não subiu pra 6+).

- [ ] **Step 3: Verificação funcional — conferir que o campo chega certo**

Depois do deploy (Task 10), cancele a assinatura da org de teste pelo fluxo normal (não-reincidente) e confirme por e-mail (ou lendo `subscriptions.last_cancel_refund_amount_cents` via SSH logo após) que o valor bate com o retornado por `cancel-subscription`.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/stripe-webhook/index.ts
git commit -m "feat(billing): webhook de cancelamento inclui resultado do reembolso no email"
```

---

## Task 6: `admin-actions/index.ts` — `grant_refund_exception` + `get_org_refund_history`

**Files:**
- Modify: `supabase/functions/admin-actions/index.ts`

**Interfaces:**
- Consome: `subscription_refunds`, `organizations.refund_exceptions_granted` (Task 1); `requireAdmin`/`auditLog`/`isValidUuid`/`jsonResponse` já importados no topo do arquivo.
- Produz: actions `grant_refund_exception` (mutação) e `get_org_refund_history` (leitura) — consumidas por `AdminOrgDetail.tsx` (Task 8).

- [ ] **Step 1: Registrar as duas actions no switch**

No bloco `switch (action) { ... }`, adicionar junto às ações de WhatsApp campaign quota já existentes:

```typescript
      case 'grant_refund_exception': return withCors(await grantRefundException(ctx, payload))
```

E junto ao bloco de "Ações de leitura cross-org":

```typescript
      case 'get_org_refund_history': return withCors(await getOrgRefundHistory(ctx, payload))
```

- [ ] **Step 2: Implementar `grantRefundException`**

Adicionar logo depois da função `resetWhatsappCampaignQuota`:

```typescript
// Concede um "passe extra" de reembolso proporcional pra esta org — gesto de
// suporte manual. Incrementa refund_exceptions_granted (migration 280); a
// regra de reincidência em cancel-subscription passa a permitir
// 1 + refund_exceptions_granted reembolsos antes de tratar como reincidente.
async function grantRefundException(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, refund_exceptions_granted').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ refund_exceptions_granted: (before.refund_exceptions_granted ?? 0) + 1 })
    .eq('id', orgId)
    .select('id, name, refund_exceptions_granted')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, { action: 'grant_refund_exception', target_org_id: orgId, before, after })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}
```

- [ ] **Step 3: Implementar `getOrgRefundHistory`**

Adicionar junto às outras funções de leitura (próximo a `getOrgAiQuota`):

```typescript
// Histórico de reembolsos proporcionais da org — pro painel admin exibir
// (Task 8). Também sinaliza se algum cartão usado por essa org já recebeu
// reembolso em OUTRA org (rastreio cruzado da regra de reincidência).
async function getOrgRefundHistory(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = String(p.org_id)

  const { data: refunds, error } = await ctx.adminClient
    .from('subscription_refunds')
    .select('id, refund_amount_cents, card_fingerprint, stripe_refund_id, created_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  if (error) throw error

  const fingerprints = [...new Set((refunds ?? []).map(r => r.card_fingerprint).filter(Boolean))] as string[]
  let sharedFingerprints = new Set<string>()
  if (fingerprints.length > 0) {
    const { data: others } = await ctx.adminClient
      .from('subscription_refunds')
      .select('card_fingerprint, org_id')
      .in('card_fingerprint', fingerprints)
      .neq('org_id', orgId)
    sharedFingerprints = new Set((others ?? []).map(o => o.card_fingerprint as string))
  }

  const { data: org } = await ctx.adminClient
    .from('organizations')
    .select('refund_exceptions_granted')
    .eq('id', orgId)
    .maybeSingle()

  return jsonResponse({
    refunds: (refunds ?? []).map(r => ({
      ...r,
      card_seen_elsewhere: r.card_fingerprint ? sharedFingerprints.has(r.card_fingerprint) : false,
    })),
    refund_exceptions_granted: org?.refund_exceptions_granted ?? 0,
  })
}
```

- [ ] **Step 4: Verificar sintaxe**

Run: `deno check --no-lock supabase/functions/admin-actions/index.ts`
Expected: 0 erros (baseline conhecido deste arquivo nesta sessão é 0).

- [ ] **Step 5: Verificação funcional — chamar a action de leitura manualmente**

Depois do deploy (Task 10), como superadmin logado no app, abra o DevTools console em `/admin` e rode (substituindo o token pelo da sessão real):

```js
fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-actions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${(await supabase.auth.getSession()).data.session.access_token}` },
  body: JSON.stringify({ action: 'get_org_refund_history', payload: { org_id: '1ebf2337-4e4e-4180-839b-3da2a7218f77' } }),
}).then(r => r.json()).then(console.log)
```

Expected: `{ refunds: [], refund_exceptions_granted: 0 }` (org de teste sem reembolsos ainda).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/admin-actions/index.ts
git commit -m "feat(admin): grant_refund_exception e get_org_refund_history"
```

---

## Task 7: `AdminAction` + rótulo de auditoria

**Files:**
- Modify: `src/types/database.ts`
- Modify: `src/pages/admin/AdminAudit.tsx`

**Interfaces:**
- Consome: nada novo.
- Produz: `AdminAction` inclui `'grant_refund_exception'` — consumido por `src/lib/admin.ts` (tipagem de `adminCall`) e `AdminOrgDetail.tsx` (Task 8).

- [ ] **Step 1: Adicionar o novo `AdminAction`**

Em `src/types/database.ts`, no bloco `export type AdminAction = ...`, adicionar ao final da lista:

```typescript
  | 'adjust_whatsapp_campaign_limit'
  | 'reset_whatsapp_campaign_quota'
  | 'grant_refund_exception'
```

- [ ] **Step 2: Adicionar o rótulo em `ACTION_LABELS`**

Em `src/pages/admin/AdminAudit.tsx`, localizar o mapa `ACTION_LABELS: Record<AdminAction, {label, color}>` e adicionar, junto às entradas de WhatsApp campaign:

```typescript
  grant_refund_exception: { label: 'Concedeu reembolso extra', color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
```

- [ ] **Step 3: Verificar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: nenhum erro (o `Record<AdminAction, ...>` força a entrada — se você esquecer o rótulo, o TypeScript já vai reclamar aqui).

- [ ] **Step 4: Commit**

```bash
git add src/types/database.ts src/pages/admin/AdminAudit.tsx
git commit -m "feat(admin): AdminAction grant_refund_exception + rotulo de auditoria"
```

---

## Task 8: `AdminOrgDetail.tsx` — histórico, exceção manual e banner

**Files:**
- Modify: `src/pages/admin/AdminOrgDetail.tsx`

**Interfaces:**
- Consome: `adminRead('get_org_refund_history', {org_id})`, `adminCall('grant_refund_exception', {org_id})` (Task 6).
- Produz: nada consumido por outra task.

- [ ] **Step 1: Adicionar o tipo de retorno da leitura**

Perto das outras interfaces do arquivo (`OrgCountStats`, `WaInstance`, etc.), adicionar:

```typescript
interface RefundHistoryEntry {
  id: string
  refund_amount_cents: number
  card_fingerprint: string | null
  stripe_refund_id: string
  created_at: string
  card_seen_elsewhere: boolean
}
```

- [ ] **Step 2: Adicionar a query de leitura**

Junto às outras `useQuery` do componente (perto de `waInstances`/`emailConfigs`):

```typescript
  const { data: refundHistory } = useQuery<{ refunds: RefundHistoryEntry[]; refund_exceptions_granted: number }>({
    queryKey: ['admin-org-refunds', orgId],
    queryFn: () => adminRead('get_org_refund_history', { org_id: orgId }),
    enabled: !!orgId,
    staleTime: 10_000,
  })
```

- [ ] **Step 3: Adicionar a mutation de conceder exceção**

Junto às outras mutations (perto de `resetWhatsappCampaignQuotaMutation`):

```typescript
  const grantRefundExceptionMutation = useMutation({
    mutationFn: () => adminCall('grant_refund_exception', { org_id: orgId }),
    onSuccess: () => {
      toast.success('Reembolso extra concedido')
      invalidate()
      qc.invalidateQueries({ queryKey: ['admin-org-refunds', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
```

- [ ] **Step 4: Adicionar o banner de alerta**

Logo depois do banner existente "Esta org ainda não tem plano ativo" (`{isAwaitingFirstSub && (...)}`), adicionar:

```typescript
      {/* Banner: última ocorrência de cancelamento/reembolso desta org */}
      {refundHistory && refundHistory.refunds.length > 0 && (() => {
        const last = refundHistory.refunds[0]
        return (
          <div className="bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 rounded-2xl p-4 flex items-start gap-3">
            <Warning size={18} weight="fill" className="text-purple-600 dark:text-purple-400 flex-shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-bold text-purple-800 dark:text-purple-300 mb-1">
                Reembolso de {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(last.refund_amount_cents / 100)} emitido
                em {new Date(last.created_at).toLocaleDateString('pt-BR')}
              </p>
              <p className="text-xs text-purple-700 dark:text-purple-300 leading-relaxed">
                {refundHistory.refunds.length} reembolso(s) no histórico desta org.
                {last.card_seen_elsewhere && ' O cartão usado aqui já recebeu reembolso em OUTRA org — revise antes de conceder exceção.'}
              </p>
            </div>
          </div>
        )
      })()}
```

- [ ] **Step 5: Adicionar a seção "Histórico de reembolsos"**

Como novo card, logo depois do card "Plano e limites" (depois do `</div>` que fecha a seção de WhatsApp campaign quota):

```typescript
      {/* Histórico de reembolsos */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Histórico de reembolsos</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => confirm({
              title: 'Conceder reembolso extra?',
              description: `${org.name} poderá receber mais 1 reembolso proporcional antes de ser tratada como reincidente. Esta ação é registrada na auditoria.`,
              confirmLabel: 'Conceder',
              onConfirm: () => grantRefundExceptionMutation.mutate(),
            })}
            disabled={grantRefundExceptionMutation.isPending}
          >
            {grantRefundExceptionMutation.isPending && <CircleNotch size={12} className="animate-spin" />}
            Conceder reembolso extra
          </Button>
        </div>
        <div className="px-6 py-4">
          <p className="text-xs text-muted-foreground mb-3">
            Passes extras concedidos: <strong>{refundHistory?.refund_exceptions_granted ?? 0}</strong>
          </p>
          {!refundHistory || refundHistory.refunds.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum reembolso emitido até agora.</p>
          ) : (
            <div className="space-y-2">
              {refundHistory.refunds.map(r => (
                <div key={r.id} className="flex items-center justify-between text-sm border-b last:border-b-0 py-2">
                  <span>{new Date(r.created_at).toLocaleDateString('pt-BR')}</span>
                  <span className="font-semibold">
                    {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(r.refund_amount_cents / 100)}
                  </span>
                  {r.card_seen_elsewhere && (
                    <span className="text-xs text-red-600 dark:text-red-400 font-medium">Cartão visto em outra org</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
```

- [ ] **Step 6: Verificar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: 0 erros.

- [ ] **Step 7: Verificação funcional no navegador**

Rode o dev server (`npm run dev`), logue como superadmin, abra `/admin/orgs/1ebf2337-4e4e-4180-839b-3da2a7218f77`. Confirme: card "Histórico de reembolsos" aparece com "Nenhum reembolso emitido até agora"; clique em "Conceder reembolso extra", confirme no diálogo, e veja o número de "Passes extras concedidos" ir de 0 pra 1 sem precisar recarregar a página.

- [ ] **Step 8: Commit**

```bash
git add src/pages/admin/AdminOrgDetail.tsx
git commit -m "feat(admin): historico de reembolsos, excecao manual e banner na tela da org"
```

---

## Task 9: `Billing.tsx` — mensagens por motivo, reativação e estimativa por uso

**Files:**
- Modify: `src/pages/Billing.tsx`

**Interfaces:**
- Consome: `cancel-subscription` com os novos campos de resposta (Task 2); `whatsappCampaignsUsed`/`whatsappCampaignLimit` já expostos por `useOrg()` (feature anterior desta sessão).
- Produz: nada consumido por outra task.

- [ ] **Step 1: Destructurar os campos de cota de WhatsApp do `useOrg()`**

Trocar:

```typescript
  const {
    org, subscription, leadsUsed, leadsLimit, extraLeads, effectiveLeadsLimit,
    leadsPercent, plan, graceDaysLeft, refetch, extraAiQualifications,
  } = useOrg()
```

por:

```typescript
  const {
    org, subscription, leadsUsed, leadsLimit, extraLeads, effectiveLeadsLimit,
    leadsPercent, plan, graceDaysLeft, refetch, extraAiQualifications,
    whatsappCampaignsUsed, whatsappCampaignLimit,
  } = useOrg()
```

- [ ] **Step 2: Atualizar `estimatedRefund` pra considerar cota usada**

Trocar o corpo da função (mantendo a assinatura/uso externo idêntico):

```typescript
  const estimatedRefund = (() => {
    if (!subscription?.current_period_end) return 0
    const periodEnd = new Date(subscription.current_period_end).getTime()
    const now = Date.now()
    const remainingMs = Math.max(0, periodEnd - now)
    const periodStartRaw = subscription.current_period_start
    let timeFraction = 0
    let price = 0
    if (periodStartRaw) {
      const periodStart = new Date(periodStartRaw).getTime()
      const totalMs = periodEnd - periodStart
      timeFraction = totalMs > 0 ? remainingMs / totalMs : 0
      const isAnnual = totalMs > 32 * 24 * 60 * 60 * 1000
      price = (isAnnual ? annualPriceMap[plan] : monthlyPriceMap[plan]) ?? 0
    } else {
      // Sem period_start: heurística — >32 dias restantes indica plano anual
      const daysRemaining = remainingMs / (1000 * 60 * 60 * 24)
      timeFraction = daysRemaining > 32 ? daysRemaining / 365 : daysRemaining / 30
      price = (daysRemaining > 32 ? annualPriceMap[plan] : monthlyPriceMap[plan]) ?? 0
    }
    // Mesma fórmula do backend (cancel-subscription): MIN(tempo restante, cota
    // não usada) — o valor real de fato debitado/reembolsado só é confirmado
    // no momento do cancelamento (depende também do histórico de reembolsos).
    const leadsFraction = leadsLimit > 0 ? leadsUsed / leadsLimit : 0
    const waFraction = whatsappCampaignLimit > 0 ? whatsappCampaignsUsed / whatsappCampaignLimit : 0
    const usageFraction = Math.max(leadsFraction, waFraction)
    const quotaAvailFraction = Math.max(0, 1 - usageFraction)
    const finalFraction = Math.min(timeFraction, quotaAvailFraction)
    return Math.round(price * finalFraction * 100) / 100
  })()
```

- [ ] **Step 3: Adicionar disclaimer no modal de confirmação**

No bloco "Reembolso proporcional estimado" do modal (`showCancelModal`), depois do parágrafo `Referente a {daysRemainingInPeriod} dias...`, adicionar:

```typescript
              <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                Referente a {daysRemainingInPeriod} dias restantes no ciclo atual.
                Creditado no cartão em até 5 dias úteis.
              </p>
              <p className="text-[11px] text-amber-600 dark:text-amber-500 mt-2">
                Valor final confirmado no momento do cancelamento — pode ser menor dependendo do uso da cota neste ciclo e do seu histórico de cancelamentos.
              </p>
```

- [ ] **Step 4: Tratar a resposta por `reason` em `handleCancelSubscription`**

Trocar:

```typescript
      toast.success('Assinatura cancelada', {
        description: json.refund_amount_brl > 0
          ? `Reembolso de R$${json.refund_amount_brl.toFixed(2)} processado no seu cartão em até 5 dias úteis.`
          : 'Sua assinatura foi cancelada com sucesso.',
      })

      refetch()
      setShowCancelModal(false)
      navigate('/billing', { replace: true })
```

por:

```typescript
      if (json.scheduled) {
        const cancelDate = json.cancel_at ? new Date(json.cancel_at).toLocaleDateString('pt-BR') : 'o fim do ciclo atual'
        toast.success('Cancelamento agendado', {
          description: `Sua assinatura continua ativa até ${cancelDate}, sem reembolso proporcional (já utilizado anteriormente nesta conta).`,
        })
      } else if (json.refund_amount_brl > 0) {
        toast.success('Assinatura cancelada', {
          description: `Reembolso de R$${json.refund_amount_brl.toFixed(2)} processado no seu cartão em até 5 dias úteis.`,
        })
      } else {
        const reasonText = json.reason === 'minimum_window'
          ? 'sem reembolso — cancelamento dentro dos primeiros dias do ciclo.'
          : 'sem reembolso proporcional neste ciclo.'
        toast.success('Assinatura cancelada', { description: `Sua assinatura foi cancelada, ${reasonText}` })
      }

      refetch()
      setShowCancelModal(false)
      navigate('/billing', { replace: true })
```

- [ ] **Step 5: Adicionar `handleReactivateSubscription` e o botão "Reativar assinatura"**

Depois de `handleCancelSubscription`, adicionar:

```typescript
  const [reactivating, setReactivating] = useState(false)
  async function handleReactivateSubscription() {
    setReactivating(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        toast.error('Sessão expirada. Faça login novamente.')
        setReactivating(false)
        return
      }
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/cancel-subscription`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ action: 'reactivate' }),
        },
      )
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Erro ao reativar')
      toast.success('Assinatura reativada — o cancelamento agendado foi desfeito.')
      refetch()
    } catch (err) {
      toast.error('Erro ao reativar', {
        description: err instanceof Error ? err.message : 'Tente novamente ou contate o suporte.',
      })
    } finally {
      setReactivating(false)
    }
  }
```

E, na "Zona de cancelamento", trocar:

```typescript
      {/* ── Zona de cancelamento ── */}
      {subscription?.stripe_subscription_id &&
        !subscription.stripe_subscription_id.startsWith('admin_trial_') &&
        !subscription.stripe_subscription_id.startsWith('admin_grant_') &&
        ['active', 'past_due'].includes(subscription.status ?? '') && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/20 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-red-100 dark:bg-red-900/50 flex-shrink-0 mt-0.5">
                <Prohibit size={17} weight="fill" className="text-red-500" />
              </div>
              <div>
                <p className="font-bold text-red-800 dark:text-red-300">Cancelar assinatura</p>
                <p className="text-sm text-red-600 dark:text-red-400 mt-0.5 max-w-md">
                  Você receberá um <strong>reembolso proporcional</strong> pelos dias não utilizados.
                  O acesso é suspenso imediatamente após o cancelamento.
                </p>
              </div>
            </div>
            <button
              onClick={() => setShowCancelModal(true)}
              className="flex-shrink-0 px-4 py-2 rounded-xl text-sm font-bold border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors"
            >
              Cancelar plano
            </button>
          </div>
        </div>
      )}
```

por:

```typescript
      {/* ── Cancelamento agendado (reincidente) — oferece reativar ── */}
      {subscription?.cancel_at_period_end && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/20 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-amber-100 dark:bg-amber-900/50 flex-shrink-0 mt-0.5">
                <Warning size={17} weight="fill" className="text-amber-500" />
              </div>
              <div>
                <p className="font-bold text-amber-800 dark:text-amber-300">Cancelamento agendado</p>
                <p className="text-sm text-amber-600 dark:text-amber-400 mt-0.5 max-w-md">
                  Sua assinatura será cancelada em {subscription.current_period_end ? new Date(subscription.current_period_end).toLocaleDateString('pt-BR') : 'breve'}, sem reembolso proporcional.
                  Você continua com acesso normal até essa data.
                </p>
              </div>
            </div>
            <button
              onClick={handleReactivateSubscription}
              disabled={reactivating}
              className="flex-shrink-0 px-4 py-2 rounded-xl text-sm font-bold border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors disabled:opacity-50"
            >
              {reactivating ? 'Reativando...' : 'Reativar assinatura'}
            </button>
          </div>
        </div>
      )}

      {/* ── Zona de cancelamento ── */}
      {subscription?.stripe_subscription_id &&
        !subscription.stripe_subscription_id.startsWith('admin_trial_') &&
        !subscription.stripe_subscription_id.startsWith('admin_grant_') &&
        !subscription.cancel_at_period_end &&
        ['active', 'past_due'].includes(subscription.status ?? '') && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/20 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-red-100 dark:bg-red-900/50 flex-shrink-0 mt-0.5">
                <Prohibit size={17} weight="fill" className="text-red-500" />
              </div>
              <div>
                <p className="font-bold text-red-800 dark:text-red-300">Cancelar assinatura</p>
                <p className="text-sm text-red-600 dark:text-red-400 mt-0.5 max-w-md">
                  Você pode receber um <strong>reembolso proporcional</strong> pelos dias não utilizados, dependendo do uso do ciclo e do seu histórico.
                  O acesso é suspenso imediatamente após o cancelamento.
                </p>
              </div>
            </div>
            <button
              onClick={() => setShowCancelModal(true)}
              className="flex-shrink-0 px-4 py-2 rounded-xl text-sm font-bold border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors"
            >
              Cancelar plano
            </button>
          </div>
        </div>
      )}
```

- [ ] **Step 6: Verificar tipos e build**

Run: `npx tsc -p tsconfig.app.json --noEmit && npm run build`
Expected: 0 erros, build conclui.

- [ ] **Step 7: Verificação funcional no navegador**

`npm run dev`, entre em `/billing` logado numa org de teste com assinatura real ativa. Confirme: (a) o modal de cancelamento mostra o disclaimer novo; (b) o texto "Cancelar assinatura" agora menciona que o reembolso "depende do uso e histórico"; (c) simule (via SSH, inserindo uma linha de teste em `subscription_refunds` pra essa org e depois removendo) o estado reincidente e confirme que o card muda pra "Cancelamento agendado" com o botão "Reativar assinatura" — depois desfaça o teste apagando a linha inserida.

- [ ] **Step 8: Commit**

```bash
git add src/pages/Billing.tsx
git commit -m "feat(billing): mensagens por motivo, reativacao e estimativa por tempo+uso"
```

---

## Task 10: Revisão de segurança, regressão e deploy guiado

- [ ] **Step 1: Security review**

Dispatch **security-reviewer** sobre o diff de `cancel-subscription/index.ts` (Task 2) + migration 280 (Task 1) + `admin-actions/index.ts` (Task 6), focando:
- Race conditions na checagem de reincidência (o lock cobre isso? já é adquirido ANTES da contagem de `subscription_refunds`?).
- `org_id` nunca vem do body — sempre resolvido via `profiles.org_id` do JWT.
- `grant_refund_exception`/`get_org_refund_history` exigem `requireAdmin` (mesmo padrão dos demais).
- A ação `reactivate` não permite reativar a assinatura de OUTRA org (checagem via `profile.org_id`, nunca um `org_id` do body).
- `subscription_refunds` tem RLS habilitado sem policies (só service_role acessa).

- [ ] **Step 2: Code review do frontend**

Dispatch **react-reviewer** sobre o diff de `Billing.tsx` (Task 9) e `AdminOrgDetail.tsx` (Task 8) — hooks, acessibilidade dos novos botões/banners, nenhuma regressão nos fluxos existentes de cancelamento/upgrade/downgrade.

- [ ] **Step 3: Regressão estática completa**

```bash
npx tsc -p tsconfig.app.json --noEmit
npm run build
deno check --no-lock supabase/functions/cancel-subscription/index.ts
deno check --no-lock supabase/functions/admin-actions/index.ts
deno check --no-lock supabase/functions/stripe-webhook/index.ts
deno check --no-lock supabase/functions/send-transactional-email/index.ts
deno check --no-lock supabase/functions/_shared/transactional-templates.ts
```
Expected: `tsc`/`build` limpos; cada `deno check` na mesma contagem de erros da baseline já registrada nesta sessão pra cada arquivo (ou 0, pros arquivos que já eram limpos).

- [ ] **Step 4: Checklist operacional — portal Stripe**

Antes do deploy, verificar no painel Stripe (Configurações → Portal do cliente, ou `stripe.billingPortal.configurations.list()` via API) se "Cancelar assinatura" está habilitado. Se estiver, desabilitar essa opção específica (manter atualização de cartão/histórico de faturas), senão as regras desta feature são inteiramente contornáveis pelo portal.

- [ ] **Step 5: Deploy — pedir confirmação explícita antes de cada etapa**

Ordem (migration sempre antes das functions que a usam):
1. Migration 280 via SSH/psql (`BEGIN; SET ROLE postgres; ...; COMMIT;`).
2. Edge Functions via SFTP: `cancel-subscription`, `admin-actions`, `stripe-webhook`, `send-transactional-email`, `_shared/transactional-templates.ts` — depois `docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions`.
3. Verificar saúde: `docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"` deve voltar `running`.
4. Frontend: `git push origin main`, depois clique manual em "Implantar" no `dizpara-front` do Easypanel (autoDeploy desligado).

- [ ] **Step 6: Verificação end-to-end em produção (org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`)**

Nunca testar com lead/org real de produção fora dessa org de teste.

1. Confirme a migration: `SELECT column_name FROM information_schema.columns WHERE table_name='subscription_refunds';` deve listar as 6 colunas.
2. Se a org de teste tiver assinatura Stripe real de teste, cancele pelo fluxo normal do app e confirme: resposta com `reason: null` (ou `minimum_window`/`no_refund_due` dependendo de quando o ciclo começou), linha nova em `subscription_refunds` SE houve reembolso > 0, e-mail de cancelamento chega com o valor certo.
3. Assine de novo (ou simule via SSH marcando a org como se tivesse uma assinatura ativa) e cancele de novo — confirme que a 2ª vez retorna `scheduled: true, reason: 'reincident'`, SEM chamar `stripe.refunds.create`, e que `subscriptions.cancel_at_period_end` fica `true` no banco.
4. No painel admin, abra a org de teste e confirme que o banner e o histórico mostram a linha do passo 2.
5. Clique em "Reativar assinatura" na tela `/billing` da org de teste (com `cancel_at_period_end=true` do passo 3) e confirme que volta a mostrar o botão normal de "Cancelar plano".
