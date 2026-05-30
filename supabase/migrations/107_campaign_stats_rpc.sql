-- RPC: campaign_stats — agrega estatísticas de campanhas sem trazer todas as linhas
-- Substitui a query sem limit em Campaigns.tsx que podia travar orgs com muitas campanhas

CREATE OR REPLACE FUNCTION public.campaign_stats()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'total',          COUNT(*),
    'concluidas',     COUNT(*) FILTER (WHERE status = 'concluida'),
    'totalEnviados',  COALESCE(SUM(sent_count), 0),
    'totalFailed',    COALESCE(SUM(failed_count), 0)
  )
  FROM public.campaigns
  WHERE org_id = public.my_org_id();
$$;

REVOKE ALL ON FUNCTION public.campaign_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_stats() TO authenticated;
