-- supabase/migrations/261_rest_pauses.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 261: Pausas de descanso automáticas — anti-ban
--
-- A cada 20-30 envios (threshold rolado por campanha), o sender agenda uma
-- pausa de 15-30min via next_batch_at (mecanismo já existente — status
-- continua 'enviando', o cron auto-resume retoma sem mudanças). Simula um
-- padrão de uso mais humano do que um fluxo contínuo e ininterrupto.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS sends_since_rest int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rest_threshold int DEFAULT NULL;

ALTER TABLE public.campaigns
  ALTER COLUMN random_interval SET DEFAULT true;

-- Recria atomic_increment_sent_today (base: migration 164) para também
-- incrementar sends_since_rest a cada chamada — mesma assinatura, mesmo
-- padrão de lock pessimista.
CREATE OR REPLACE FUNCTION public.atomic_increment_sent_today(
  p_campaign_id uuid,
  p_delta       integer,
  p_date        text
)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_current      integer;
  v_current_date text;
  v_new          integer;
BEGIN
  SELECT sent_today, sent_today_date
    INTO v_current, v_current_date
    FROM campaigns
   WHERE id = p_campaign_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF v_current_date IS DISTINCT FROM p_date THEN
    v_current := 0;
  END IF;

  v_new := v_current + p_delta;

  UPDATE campaigns
     SET sent_today       = v_new,
         sent_today_date  = p_date,
         sends_since_rest = sends_since_rest + p_delta
   WHERE id = p_campaign_id;

  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM authenticated;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM anon;
