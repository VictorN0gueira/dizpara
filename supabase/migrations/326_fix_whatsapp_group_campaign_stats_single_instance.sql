-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 9 da auditoria completa (2026-07-28, continuação): whatsapp_group_campaign_stats
-- (migration 277) filtra por cr.whatsapp_instance_id = p_instance_id, mas essa coluna
-- só é preenchida em campaign_recipients por assign_instance_splits() (modo
-- MULTI-instância, 2+ instâncias). No modo single-instância — o disparo padrão pra
-- grupo — o registro do recipient nunca grava whatsapp_instance_id; quem carrega essa
-- informação é campaigns.whatsapp_instance_id (nível campanha). Resultado: toda
-- campanha de grupo em modo single-instância aparecia com KPIs zerados/"—" no painel
-- do grupo, mesmo tendo enviado com sucesso (confirmado pela lista de campanhas
-- disparadas, que consulta direto por group_jid e mostra os envios corretamente).
--
-- Mesmo padrão de bug (e mesmo fix) já corrigido nesta sessão pra reply_rate/sentinel
-- em whatsapp-webhook: usar COALESCE(recipient.instance_id, campaign.instance_id) em
-- vez de só um dos dois, cobrindo os dois modos.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.whatsapp_group_campaign_stats(p_instance_id uuid)
RETURNS TABLE (
  group_jid      text,
  campaign_count bigint,
  last_sent_at   timestamptz,
  sent_count     bigint,
  failed_count   bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    cr.group_jid,
    count(DISTINCT cr.campaign_id) AS campaign_count,
    max(cr.sent_at)                AS last_sent_at,
    count(*) FILTER (WHERE cr.status = 'enviado') AS sent_count,
    count(*) FILTER (WHERE cr.status = 'falhou')  AS failed_count
  FROM public.campaign_recipients cr
  JOIN public.campaigns c        ON c.id = cr.campaign_id
  JOIN public.whatsapp_instances wi ON wi.id = p_instance_id
  WHERE cr.recipient_type = 'wa_group'
    AND COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = public.my_org_id()
    AND wi.org_id = public.my_org_id()
  GROUP BY cr.group_jid;
$$;

-- Grants já existentes (migration 277) permanecem — CREATE OR REPLACE preserva.
