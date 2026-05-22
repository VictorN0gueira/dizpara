-- Migration 056: Atomic recipient claiming + instance-level warmup enforcement
--
-- Problema 1 — Race condition de destinatários
--   send-whatsapp e send-email usam SELECT ... WHERE status='pendente' sem lock.
--   Se duas invocações rodarem em paralelo (usuário clica "Retomar" enquanto
--   a chain auto-invocada ainda está rodando), ambas buscam os mesmos destinatários
--   e enviam mensagem/email duplicado para o mesmo lead.
--
-- Solução 1 — claim_campaign_recipients RPC
--   Usa FOR UPDATE SKIP LOCKED para claims atômicos. Destinatários recebem
--   status='processando' enquanto a edge function trabalha neles. Se a função
--   crashar (timeout Supabase), o campo claimed_at > 10 min dispara auto-reset.
--
-- Problema 2 — Bypass de warmup por múltiplas campanhas na mesma instância
--   sent_today é por campanha. Duas campanhas na mesma instância WA contam
--   separadamente → enviam o dobro do limite de aquecimento (ex: 40+40=80/dia
--   num número novo que deveria mandar no máximo 40).
--
-- Solução 2 — get_instance_sent_today RPC
--   Soma o sent_today de todas as campanhas ativas/pausadas com a mesma instância,
--   desconsiderando campanhas de outros dias. A edge function send-whatsapp usa
--   esse total para checar o limite de warmup.

-- ============================================================
-- 1. Adicionar status 'processando' em campaign_recipients
-- ============================================================

-- Dropar constraint existente e recriar com 'processando'
ALTER TABLE public.campaign_recipients
  DROP CONSTRAINT IF EXISTS campaign_recipients_status_check;

ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT campaign_recipients_status_check
  CHECK (status IN ('pendente', 'processando', 'enviado', 'falhou', 'abriu', 'clicou'));

-- Campo para detectar claims orphaned (edge function que crashou)
ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

-- ============================================================
-- 2. RPC para claim atômico de destinatários (anti-duplicata)
-- ============================================================

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id uuid,
  p_batch_size  int
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Cleanup: reset 'processando' orphans (edge function crashou/timeout > 10 min)
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Atomic claim: marca como 'processando' usando FOR UPDATE SKIP LOCKED.
  -- Se outra invocação já tem lock em algum desses registros, pula para o próximo.
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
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

GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int) TO service_role;

-- ============================================================
-- 3. RPC: total enviado hoje por instância WhatsApp (warmup multi-campanha)
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_instance_sent_today(
  p_instance_id   uuid,
  p_exclude_campaign uuid,
  p_today         date
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total int;
BEGIN
  SELECT COALESCE(SUM(CASE WHEN sent_today_date = p_today THEN sent_today ELSE 0 END), 0)
  INTO v_total
  FROM public.campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND id <> p_exclude_campaign
    AND status IN ('enviando', 'pausada', 'concluida');

  RETURN v_total;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_instance_sent_today(uuid, uuid, date) TO service_role;
