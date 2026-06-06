-- Migration 135: Sequências param quando assinatura é cancelada
--
-- Problema: get_ready_sequence_steps não verificava o status da assinatura
-- da organização. Quando uma assinatura era cancelada, campanhas em sequência
-- continuavam avançando e enviando mensagens (WhatsApp/email), dando acesso
-- gratuito ao produto após o cancelamento.
--
-- Fix: adicionar JOIN com subscriptions para filtrar apenas orgs com assinatura
-- ativa (active, past_due = dentro do grace period, trialing = admin trial ou
-- trial Stripe real). Estados 'canceled', 'canceling', 'unpaid' e 'paused'
-- são excluídos — sequências param imediatamente para esses orgs.

CREATE OR REPLACE FUNCTION public.get_ready_sequence_steps()
RETURNS TABLE (
  id uuid,
  campaign_id uuid,
  org_id uuid,
  step_order integer,
  channel text,
  delay_condition text
)
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    cs.id,
    cs.campaign_id,
    cs.org_id,
    cs.step_order,
    cs.channel,
    cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (
    prev_cs.campaign_id = cs.campaign_id
    AND prev_cs.step_order = cs.step_order - 1
  )
  -- Só avança sequências de orgs com assinatura ativa.
  -- 'canceling' é excluído: a função cancel-subscription coloca o lock
  -- neste estado enquanto processa o cancelamento.
  JOIN subscriptions sub ON (
    sub.org_id = cs.org_id
    AND sub.status IN ('active', 'past_due', 'trialing')
  )
  WHERE
    cs.status = 'pending'
    AND prev_cs.status = 'completed'
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.status IN ('enviando', 'concluida')
    );
$$;

REVOKE EXECUTE ON FUNCTION public.get_ready_sequence_steps() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_ready_sequence_steps() FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_ready_sequence_steps() FROM authenticated;
