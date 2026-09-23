-- Migration 526: RPC instance-scoped de "última resposta no WhatsApp" -- irmã
-- de get_leads_last_whatsapp_reply (migration 290), que é org-wide (ignora
-- QUAL conexao respondeu). Para o wizard de campanha isso nao serve: a janela
-- de 24h da Meta (customer service window) e por PAR instancia+telefone, nao
-- por org (_shared/whatsapp/window-check.ts, isWithin24hWindow). Uma funcao
-- nova em vez de mudar a assinatura da existente -- Leads.tsx ja chama a
-- org-wide sem parametro de instancia, mudar isso quebraria esse caller.
CREATE OR REPLACE FUNCTION public.get_leads_last_whatsapp_reply_by_instance(
  p_lead_ids uuid[],
  p_instance_id uuid
)
RETURNS TABLE(lead_id uuid, last_reply_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT wm.lead_id, max(wm.sent_at) AS last_reply_at
  FROM public.whatsapp_messages wm
  JOIN public.whatsapp_instances wi ON wi.id = wm.instance_id
  WHERE wm.instance_id = p_instance_id
    AND wm.direction = 'inbound'
    AND wm.lead_id = ANY(p_lead_ids)
    AND wi.org_id = public.my_org_id()
  GROUP BY wm.lead_id;
$$;

REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) FROM anon;
REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
