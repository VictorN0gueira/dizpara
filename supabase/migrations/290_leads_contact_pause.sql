-- Migration 290: estado de "pausa"/"sinalização" de contato + pode_contatar()
-- (Fase 2.4 + 7.2 do plano de melhorias de Leads)
--
-- Distinto do opt-out definitivo (unsubscribed_whatsapp/unsubscribed_email,
-- que só é gravado por confirmação humana ou pelo regex exato de opt-out já
-- existente). Este é um estado intermediário, automático e determinístico:
--
-- - contact_pause_at/contact_pause_reason: alta confiança — pausa o envio de
--   WhatsApp até um humano confirmar (vira opt-out definitivo) ou descartar
--   ("foi engano", limpa os campos).
-- - contact_flag_at/contact_flag_reason: média confiança — só sinaliza pra
--   revisão, não pausa nada.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS contact_pause_at timestamptz,
  ADD COLUMN IF NOT EXISTS contact_pause_reason text,
  ADD COLUMN IF NOT EXISTS contact_flag_at timestamptz,
  ADD COLUMN IF NOT EXISTS contact_flag_reason text;

-- pode_contatar(): fonte única de verdade sobre se um lead pode ser
-- contatado por um canal. Precisa ser chamável tanto de dentro de SQL
-- (WHERE clauses em queries de envio em massa) quanto via RPC pelas Edge
-- Functions — é assim que se evita a classe de bug que já mordeu este
-- projeto (o filtro de export de leads escrito 3x e fora de sincronia,
-- corrigido na Fase 1 com applyLeadFilters). Aqui a mesma ideia vale pro
-- lado do banco: nunca reimplementar esta regra em cada Edge Function.
CREATE OR REPLACE FUNCTION public.pode_contatar(p_lead_id uuid, p_canal text)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT CASE p_canal
    WHEN 'email' THEN NOT COALESCE(l.unsubscribed_email, false)
    WHEN 'whatsapp' THEN NOT COALESCE(l.unsubscribed_whatsapp, false) AND l.contact_pause_at IS NULL
    ELSE false
  END
  FROM public.leads l
  WHERE l.id = p_lead_id;
$$;

REVOKE ALL ON FUNCTION public.pode_contatar(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pode_contatar(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.pode_contatar(uuid, text) TO authenticated, service_role;

-- Indicador "respondeu · há Xh" na lista de Leads (Fase 2.4, item 1) — uma
-- query agregada por lote de ids, mesmo padrão da migration 289
-- (get_leads_last_interaction): uma chamada por página, não uma por linha.
CREATE OR REPLACE FUNCTION public.get_leads_last_whatsapp_reply(p_lead_ids uuid[])
RETURNS TABLE(lead_id uuid, last_reply_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT wm.lead_id, max(wm.sent_at) AS last_reply_at
  FROM public.whatsapp_messages wm
  WHERE wm.org_id = public.my_org_id()
    AND wm.direction = 'inbound'
    AND wm.lead_id = ANY(p_lead_ids)
  GROUP BY wm.lead_id;
$$;

REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leads_last_whatsapp_reply(uuid[]) TO authenticated;
