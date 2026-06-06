-- Migration 123: Fix sequence step sending
--
-- Problema: send-whatsapp ignorava step_id ao ser chamado pelo advance-sequence:
--   1. claim_campaign_recipients claimava TODOS os destinatários da campanha,
--      não apenas os do step atual — mesclando steps diferentes no mesmo lote
--   2. body_text era lido de campaigns.body_text (NULL em campanhas sequência)
--   3. media_url/media_type vinham da campanha, não do step
--   4. A instância WhatsApp usada era a da campanha, não do step
--   5. next_batch_at não preservava step_id → auto-resume não sabia qual step retomar
--
-- Solução:
--   1. claim_campaign_recipients aceita p_step_id optional → filtra por step
--   2. campaigns.next_batch_step_id persiste o step em execução nos delays inter-lote

-- ============================================================
-- 1. Coluna next_batch_step_id em campaigns
-- ============================================================
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS next_batch_step_id uuid;

-- FK permissiva: SET NULL se o step for deletado (campanha pode continuar)
ALTER TABLE public.campaigns
  DROP CONSTRAINT IF EXISTS campaigns_next_batch_step_id_fkey;
ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_next_batch_step_id_fkey
  FOREIGN KEY (next_batch_step_id) REFERENCES public.campaign_steps(id) ON DELETE SET NULL;

-- ============================================================
-- 2. Atualizar claim_campaign_recipients com p_step_id opcional
-- ============================================================
CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id uuid,
  p_batch_size  int,
  p_step_id     uuid DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Cleanup: reset 'processando' orphans (edge function crashou/timeout > 10 min).
  -- Quando p_step_id é fornecido, limpa apenas orphans daquele step.
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND (p_step_id IS NULL OR step_id = p_step_id)
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Atomic claim: marca como 'processando' usando FOR UPDATE SKIP LOCKED.
  -- Quando p_step_id é fornecido, filtra apenas destinatários daquele step.
  -- Quando NULL, comportamento original: todos os pendentes da campanha.
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
    ORDER BY cr.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;

-- Revogar grant antigo (assinatura antiga uuid,int) e re-grant com nova assinatura
REVOKE ALL ON FUNCTION public.claim_campaign_recipients(uuid, int) FROM service_role;
GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid) TO service_role;
