-- supabase/migrations/262_engagement_sentinel.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 262: Sentinela de engajamento — anti-ban
--
-- Se uma campanha envia 30+ mensagens sem NENHUMA resposta, isso é um sinal
-- forte de que o número está sendo silenciosamente restringido ("shadow
-- ban") pelo algoritmo do WhatsApp/Meta — continuar disparando só piora.
-- O sender pausa a campanha com pause_reason='no_engagement' e notifica.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS replied_at timestamptz DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_campaign_recipients_replied_at
  ON public.campaign_recipients (campaign_id)
  WHERE replied_at IS NOT NULL;

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS sentinel_baseline_sent int NOT NULL DEFAULT 0;

-- Momento em que a janela do sentinela foi armada. NULL = ainda não armada
-- (campanhas criadas antes desta feature, ou campanhas novas na primeira
-- invocação) — a checagem de respostas é sempre relativa a este timestamp,
-- nunca "desde sempre", senão respostas antigas mascaram um shadow-ban novo.
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS sentinel_baseline_at timestamptz DEFAULT NULL;

-- Recria o CHECK de pause_reason incluindo 'no_engagement'. Localiza o
-- constraint dinamicamente (nunca por nome fixo — o nome real nunca foi
-- confirmado contra o banco em produção).
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT con.conname INTO v_conname
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'campaigns'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%pause_reason%';
  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.campaigns DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check
  CHECK (pause_reason IS NULL OR pause_reason IN ('user', 'daily_limit', 'rate_limit', 'error', 'no_engagement'));

-- Recria resume_campaign (base: migration 239) — ao retomar de
-- 'no_engagement', re-arma a janela do sentinela (sentinel_baseline_sent =
-- sent_count atual), para que a próxima checagem só conte envios NOVOS a
-- partir da retomada, não os que já causaram a pausa.
CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status       text;
  v_pause_reason text;
  v_sent_count   int;
BEGIN
  SELECT status, pause_reason, sent_count INTO v_status, v_pause_reason, v_sent_count
  FROM public.campaigns
  WHERE id = p_id AND org_id = public.my_org_id();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaign_steps
  SET status = 'pending', started_at = NULL
  WHERE campaign_id = p_id AND status = 'running';

  UPDATE public.campaigns
  SET status              = 'enviando',
      pause_reason        = NULL,
      next_batch_at       = NULL,
      next_batch_step_id  = NULL,
      sentinel_baseline_sent = CASE WHEN v_pause_reason = 'no_engagement' THEN v_sent_count ELSE sentinel_baseline_sent END,
      sentinel_baseline_at   = CASE WHEN v_pause_reason = 'no_engagement' THEN now() ELSE sentinel_baseline_at END
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.resume_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid) TO authenticated;
