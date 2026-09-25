-- Migration 532 — Fase 3: saúde/pagamento da WABA em whatsapp_instances +
-- trigger novo protegendo essas colunas E quality_rating/messaging_limit_tier
-- (que já existiam sem proteção nenhuma -- achado de segurança do plano).
--
-- Não reescreve prevent_whatsapp_instance_sensitive_update (migration 527) --
-- função NOVA, dedicada, pra não arriscar perder os bypasses de GUC que
-- aquela função já acumula (mesma lição do prevent_profile_sensitive_update
-- documentada no CLAUDE.md).
--
-- billing_status é DERIVADO de health_status da Graph API (Bloco 5, Fase 3)
-- e NÃO reflete billing em tempo real -- confirmado ao vivo em 2026-09-24/25
-- (ver docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md): ficou
-- reportando erro de pagamento por quase 24h depois de um envio pago real
-- já ter funcionado. Consumidores desta coluna devem tratá-la como aviso,
-- nunca bloqueio duro.

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS billing_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS billing_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS waba_currency text,
  ADD COLUMN IF NOT EXISTS waba_health jsonb;
ALTER TABLE public.whatsapp_instances
  ADD CONSTRAINT whatsapp_instances_billing_status_check CHECK (billing_status IN ('unknown', 'ok', 'missing', 'limited', 'blocked'));

CREATE OR REPLACE FUNCTION public.prevent_whatsapp_instance_meta_state_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Alteração direta de dados de saúde/qualidade da Meta não permitida' USING ERRCODE = 'insufficient_privilege';
END;
$function$;

-- Trigger por LISTA DE COLUNAS -- só dispara quando alguma dessas colunas
-- está no SET da UPDATE (semântica nativa do Postgres pra "BEFORE UPDATE OF"),
-- então não precisa comparar NEW/OLD: nenhum caller fora do service_role
-- deveria sequer tentar tocar essas colunas.
CREATE TRIGGER trg_prevent_whatsapp_instance_meta_state_update
  BEFORE UPDATE OF quality_rating, messaging_limit_tier, billing_status, billing_checked_at, waba_currency, waba_health
  ON public.whatsapp_instances
  FOR EACH ROW EXECUTE FUNCTION public.prevent_whatsapp_instance_meta_state_update();

COMMENT ON COLUMN public.whatsapp_instances.billing_status IS 'Fase 3: derivado de health_status da Graph API (Bloco 5) -- NÃO é tempo real, pode ficar horas desatualizado (achado ao vivo 2026-09-24/25)';
