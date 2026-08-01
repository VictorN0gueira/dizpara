-- ─────────────────────────────────────────────────────────────────────────────
-- 393: sends_since_rest contaminado por e-mail (achado 11.5 — MÉDIO)
--
-- PROBLEMA: atomic_increment_sent_today (migration 261) é chamada por
-- send-whatsapp E send-email (mesma RPC, mesmo contador `sent_today`
-- genérico — correto). Mas a mesma função TAMBÉM incrementa
-- `sends_since_rest`, que é especificamente o contador de pausas de
-- descanso ANTI-BAN DO WHATSAPP (migration 261, lido só por
-- maybeScheduleRest em send-whatsapp). Numa sequência que mistura e-mail e
-- WhatsApp, cada e-mail enviado empurrava esse contador pra cima sem
-- nenhuma relação com o WhatsApp real — fazendo o freio de descanso do
-- WhatsApp disparar cedo demais, baseado em tráfego de um canal totalmente
-- diferente.
--
-- FIX: novo parâmetro `p_track_rest` (default TRUE, preserva o
-- comportamento pros call-sites existentes de send-whatsapp) controla se
-- `sends_since_rest` é incrementado nesta chamada. send-email passa FALSE.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.atomic_increment_sent_today(
  p_campaign_id uuid,
  p_delta       integer,
  p_date        text,
  p_track_rest  boolean DEFAULT true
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
         sends_since_rest = CASE WHEN p_track_rest THEN sends_since_rest + p_delta ELSE sends_since_rest END
   WHERE id = p_campaign_id;

  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text, boolean) FROM authenticated;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text, boolean) TO service_role;

-- Assinatura antiga (3 args) fica órfã pro PostgREST resolver com o novo
-- default — remove pra não sobrar ambiguidade de overload.
DROP FUNCTION IF EXISTS public.atomic_increment_sent_today(uuid, integer, text);
