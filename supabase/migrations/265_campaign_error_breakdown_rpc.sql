-- RPC: campaign_error_breakdown — GROUP BY error_kind real no banco, sem o
-- limite de 3000 linhas client-side que CampaignDetail.tsx usa hoje (a
-- agregação atual roda sobre o array já carregado no navegador e subestima
-- a taxa em campanhas grandes).

CREATE OR REPLACE FUNCTION public.campaign_error_breakdown(p_campaign_id uuid)
RETURNS TABLE(error_kind text, count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COALESCE(cr.error_kind, 'unknown') AS error_kind,
    COUNT(*) AS count
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE cr.campaign_id = p_campaign_id
    AND c.org_id = public.my_org_id()
    AND cr.status = 'falhou'
  GROUP BY COALESCE(cr.error_kind, 'unknown')
  ORDER BY count DESC;
$$;

REVOKE ALL ON FUNCTION public.campaign_error_breakdown(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_error_breakdown(uuid) TO authenticated;
