-- Fase 9 da auditoria completa (2026-07-30, continuação): o aviso de opt-out/
-- WhatsApp inválido antes de disparar (Fase 8.6) só existia no modo "Leads"
-- (seleção manual, dados já carregados em memória) — nos modos Grupos/Smart
-- List, os leads resolvidos podem passar de milhares, e um .select().in(id,
-- ids) via GET arriscaria estourar limite de URL (mesmo problema já corrigido
-- em LeadGroupDetail.tsx nesta sessão). RPC via POST não tem esse limite —
-- o array vai no corpo da requisição, não na URL.
--
-- SECURITY INVOKER (não DEFINER): respeita a RLS normal de leads — o
-- chamador só vê leads da própria org de qualquer forma, sem precisar
-- filtrar org_id explicitamente aqui.

CREATE OR REPLACE FUNCTION public.get_at_risk_recipient_ids(p_lead_ids uuid[], p_channel text)
RETURNS uuid[]
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
STABLE
AS $$
  SELECT COALESCE(array_agg(id), '{}')
  FROM public.leads
  WHERE id = ANY(p_lead_ids)
    AND (
      (p_channel = 'email' AND unsubscribed_email = true)
      OR (p_channel = 'whatsapp' AND (
        unsubscribed_whatsapp = true
        OR contact_pause_at IS NOT NULL
        OR whatsapp_valid = false
      ))
    );
$$;

REVOKE ALL ON FUNCTION public.get_at_risk_recipient_ids(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_at_risk_recipient_ids(uuid[], text) TO authenticated;
