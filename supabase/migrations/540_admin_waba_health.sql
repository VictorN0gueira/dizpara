-- Migration 540 — RPC admin cross-org de saude das WABAs, pro superadmin
-- ver de relance quais clientes estao em risco reputacional pro app Tech
-- Provider compartilhado da DizPara. Mesmo padrao de
-- admin_whatsapp_campaign_health() (migration 509): SECURITY DEFINER,
-- checa is_platform_admin() dentro da funcao, GRANT pra authenticated (o
-- check interno e a protecao real, nao o GRANT).
--
-- Prioriza (ORDER BY) o que exige atencao primeiro: quality_rating RED,
-- billing_status blocked/missing, depois YELLOW/limited, depois o resto.
CREATE OR REPLACE FUNCTION public.admin_waba_health()
RETURNS TABLE (
  org_id uuid,
  org_name text,
  instance_id uuid,
  instance_name text,
  quality_rating text,
  messaging_limit_tier text,
  billing_status text,
  billing_checked_at timestamptz,
  risk_rank int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    o.id,
    o.name,
    wi.id,
    wi.instance_name,
    wi.quality_rating,
    wi.messaging_limit_tier,
    wi.billing_status,
    wi.billing_checked_at,
    CASE
      WHEN wi.quality_rating = 'RED' OR wi.billing_status IN ('blocked', 'missing') THEN 0
      WHEN wi.quality_rating = 'YELLOW' OR wi.billing_status = 'limited' THEN 1
      ELSE 2
    END AS risk_rank
  FROM public.whatsapp_instances wi
  JOIN public.organizations o ON o.id = wi.org_id
  WHERE wi.provider = 'meta_official'
  ORDER BY risk_rank ASC, wi.billing_checked_at ASC NULLS FIRST;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_waba_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_waba_health() TO authenticated;
