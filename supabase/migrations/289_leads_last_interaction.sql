-- Migration 289: RPC de "última interação" por lead (Fase 2.3 do plano de
-- melhorias da tela de Leads)
--
-- Hoje não existe nenhuma noção de "último contato" na tela de Leads — o
-- dado já existe (campaign_recipients), só nunca foi agregado por lead_id.
-- Uma query agregada por lote de ids evita N+1 (uma chamada por página de
-- ~20 leads, não uma por linha).

CREATE OR REPLACE FUNCTION public.get_leads_last_interaction(p_lead_ids uuid[])
RETURNS TABLE(lead_id uuid, campaign_count bigint, last_sent_at timestamptz, last_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    cr.lead_id,
    count(*) AS campaign_count,
    max(cr.sent_at) AS last_sent_at,
    -- status do envio mais recente (não o "melhor" status já visto) — condiz
    -- com a leitura de "última interação", não "melhor interação".
    (array_agg(cr.status ORDER BY cr.sent_at DESC NULLS LAST))[1] AS last_status
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE c.org_id = public.my_org_id()
    AND cr.recipient_type = 'lead'
    AND cr.lead_id = ANY(p_lead_ids)
  GROUP BY cr.lead_id;
$$;

REVOKE ALL ON FUNCTION public.get_leads_last_interaction(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_last_interaction(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leads_last_interaction(uuid[]) TO authenticated;
