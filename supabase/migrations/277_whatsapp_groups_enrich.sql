-- Enriquecimento do catálogo de grupos de WhatsApp + RPC de estatísticas de
-- campanha por grupo, para a tela de detalhe de grupo (/whatsapp-groups/:id)
-- e o contador "N campanhas" nos cards da lista.
--
-- Colunas novas em whatsapp_groups: dados que a Evolution API fornece na
-- própria chamada de fetchAllGroups (com getParticipants=true) e que hoje
-- não são capturados. invite_code/invite_fetched_at são preenchidos sob
-- demanda por uma Edge Function separada (fetch-whatsapp-group-invite),
-- não pela sincronização em massa.

ALTER TABLE public.whatsapp_groups
  ADD COLUMN description       text,
  ADD COLUMN group_created_at  timestamptz,
  ADD COLUMN owner_jid         text,
  ADD COLUMN admins            jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN is_restricted     boolean NOT NULL DEFAULT false,
  ADD COLUMN invite_code       text,
  ADD COLUMN invite_fetched_at timestamptz;

-- RPC: estatísticas de disparo por group_jid, para uma instância. Usada
-- tanto pelo card da lista (contador "N campanhas") quanto pelos KPIs do
-- detalhe do grupo. Isolamento por org garantido via join com campaigns
-- filtrado por my_org_id() — a instância em si também é validada contra a
-- org do chamador (WHERE wi.org_id = my_org_id()), então um p_instance_id
-- de outra org simplesmente não retorna linhas (sem erro, sem vazamento).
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
    AND cr.whatsapp_instance_id = p_instance_id
    AND c.org_id = public.my_org_id()
    AND wi.org_id = public.my_org_id()
  GROUP BY cr.group_jid;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_group_campaign_stats(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.whatsapp_group_campaign_stats(uuid) TO authenticated;
