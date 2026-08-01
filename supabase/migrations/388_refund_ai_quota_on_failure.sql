-- ─────────────────────────────────────────────────────────────────────────────
-- 388: refund_ai_quota (achado 9.3 — ALTO)
--
-- PROBLEMA: checkAndConsumeAiQuota (_shared/aiQuota.ts) reserva a cota ANTES
-- da chamada ao provedor de IA (correto — evita reservar depois de já ter
-- gasto o dinheiro). Mas quando a chamada falha (OpenAI instável, timeout,
-- resposta malformada), nenhum consumidor devolvia a unidade reservada.
-- Um lote de 50 leads com a OpenAI oscilando queima as 50 unidades de cota
-- da org e não produz nenhuma tag/qualificação.
--
-- FIX: RPC simétrica ao increment_ai_quota, que devolve `p_weight` unidades
-- pro bucket correto — extras (organizations.extra_ai_qualifications) ou
-- contador semanal (ai_weekly_quota.count) — dependendo de onde o débito
-- original saiu (`from_extras`, já retornado por increment_ai_quota e
-- propagado em AiQuotaResult). GREATEST(0, ...) em ambos os lados evita
-- saldo negativo por reembolso duplicado/fora de ordem.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.refund_ai_quota(
  p_org_id UUID,
  p_weight NUMERIC,
  p_from_extras BOOLEAN DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_week_start DATE;
BEGIN
  IF p_from_extras THEN
    UPDATE public.organizations
       SET extra_ai_qualifications = extra_ai_qualifications + p_weight
     WHERE id = p_org_id;
  ELSE
    v_week_start := date_trunc('week', CURRENT_DATE)::DATE;
    UPDATE public.ai_weekly_quota
       SET count = GREATEST(0, count - p_weight)
     WHERE org_id = p_org_id AND week_start = v_week_start;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.refund_ai_quota(UUID, NUMERIC, BOOLEAN) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.refund_ai_quota(UUID, NUMERIC, BOOLEAN) TO service_role;
