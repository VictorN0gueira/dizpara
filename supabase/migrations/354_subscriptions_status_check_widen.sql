-- Ultimate Code Review — Fase 0.2/0.3: alarga o CHECK de subscriptions.status.
--
-- Achado CRÍTICO: o CHECK original (migration 009) só aceita
-- ('active','trialing','past_due','canceled','incomplete','unpaid'). Dois
-- caminhos de produção gravam valores fora dessa lista e nunca checam o
-- erro do UPDATE, então a violação (23514) é engolida em silêncio:
--
--   1. cancel-subscription/index.ts grava status='canceling' como lock
--      atômico antes de chamar o Stripe (linhas 163/173). O UPDATE falha,
--      `count` some, e o fallback de "roubar lock expirado" falha pelo
--      mesmo motivo → 409 "Cancelamento já está em andamento" eterno.
--      Nenhum cliente consegue cancelar nem ser reembolsado.
--   2. stripe-webhook/index.ts grava status='paused' no evento
--      `customer.subscription.paused` (linha 841) sem checar `error`. O
--      UPDATE falha, o status real na Stripe (paused) nunca é refletido,
--      mas o UPDATE seguinte em `organizations` (linha 846, sem guarda)
--      roda de qualquer forma — a org fica com status desatualizado
--      (ex.: 'active') e o plano já rebaixado.
--
-- Também alargamos para 'incomplete_expired', que a Stripe emite e que o
-- webhook grava cru em customer.subscription.updated (linha 719: `sub.status`
-- direto quando != 'active') — hoje sujeito ao mesmo silenciamento porque
-- aquele UPDATE específico não tinha esse valor coberto.
--
-- Mudança é puramente aditiva (ALTER TABLE ... DROP + ADD CONSTRAINT com
-- lista maior) — não remove nenhum valor aceito hoje, não migra dados.

alter table public.subscriptions
  drop constraint if exists subscriptions_status_check;

alter table public.subscriptions
  add constraint subscriptions_status_check
  check (status in (
    'active',
    'trialing',
    'past_due',
    'canceled',
    'canceling',
    'incomplete',
    'incomplete_expired',
    'unpaid',
    'paused'
  ));
