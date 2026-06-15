BEGIN;

-- Migration 203: RPC get_instance_campaign_stats para o dashboard de analytics
--
-- Retorna estatísticas agregadas por instância WhatsApp para o período
-- selecionado no filtro de analytics. Usado pelo componente InstanceStats.tsx.

CREATE OR REPLACE FUNCTION public.get_instance_campaign_stats(
  p_start timestamptz,
  p_end   timestamptz
)
RETURNS TABLE(
  instance_id   uuid,
  instance_name text,
  phone_number  text,
  sent_count    bigint,
  failed_count  bigint,
  campaign_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    wi.id                                        AS instance_id,
    wi.instance_name                             AS instance_name,
    COALESCE(wi.phone_number, '')                AS phone_number,
    COUNT(*) FILTER (WHERE cr.status IN ('enviado', 'abriu', 'clicou'))  AS sent_count,
    COUNT(*) FILTER (WHERE cr.status = 'falhou')                         AS failed_count,
    COUNT(DISTINCT cr.campaign_id)               AS campaign_count
  FROM public.whatsapp_instances wi
  JOIN public.campaign_recipients cr ON cr.whatsapp_instance_id = wi.id
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE wi.org_id = public.my_org_id()
    AND cr.updated_at >= p_start
    AND cr.updated_at <  p_end
    AND c.org_id = public.my_org_id()
  GROUP BY wi.id, wi.instance_name, wi.phone_number
  ORDER BY sent_count DESC;
END;
$$;

-- Garante que apenas membros da org acessam (SECURITY DEFINER usa my_org_id())
REVOKE ALL ON FUNCTION public.get_instance_campaign_stats(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_campaign_stats(timestamptz, timestamptz) TO authenticated;

COMMIT;
