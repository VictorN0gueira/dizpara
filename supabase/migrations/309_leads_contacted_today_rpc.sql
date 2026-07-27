-- =============================================================================
-- Migration 309: RPC get_leads_contacted_today
--
-- Suporte à feature "visibilidade do cooldown anti-ban" (ver spec em
-- docs/superpowers/specs/2026-07-27-cooldown-visibility-design.md).
-- lead_instance_contacted tem RLS authenticated_deny (migration 206) — o
-- frontend não pode ler direto. Esta RPC SECURITY DEFINER expõe só o
-- necessário: quais destes leads já foram contatados HOJE por esta
-- instância, escopada pela org do usuário via join em whatsapp_instances
-- (mesmo padrão de campaign_interactive_summary, migration 308).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_leads_contacted_today(
  p_lead_ids uuid[],
  p_instance_id uuid
)
RETURNS TABLE(lead_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT lic.lead_id
  FROM public.lead_instance_contacted lic
  JOIN public.whatsapp_instances wi ON wi.id = lic.instance_id
  WHERE lic.instance_id = p_instance_id
    AND lic.contact_date = CURRENT_DATE
    AND lic.lead_id = ANY(p_lead_ids)
    AND wi.org_id = public.my_org_id();
$$;

REVOKE ALL ON FUNCTION public.get_leads_contacted_today(uuid[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_leads_contacted_today(uuid[], uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
