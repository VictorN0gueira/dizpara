-- Migration 509 — RPC agregadora pro bloco "Campanha" do card WhatsApp de
-- /admin/sistema, espelhando a estrutura de admin_email_health() (migration
-- 432) mas pra canal WhatsApp. Motivo real: usuário reportou confusão ao
-- ver o card "Automação (Gatilhos/Fluxos)" (migration 507/tarefa desta
-- sessão) mostrando 0 envios mesmo a org tendo disparado 148 mensagens de
-- WhatsApp via CAMPANHA no período — o card de automação nunca teve a
-- intenção de contar campanha (esse dado já existe via "Campanhas WA" no
-- topo do painel e via "Pipeline de Campanhas"), mas a UI não deixava essa
-- distinção óbvia como faz no card de E-mail (Campanha vs Transacional
-- lado a lado). Função NOVA e independente — não generalizamos
-- admin_email_health() pra não arriscar regressão num código já em
-- produção usado por outro consumer (EmailHealthSection).
--
-- Status de campaign_recipients pra canal whatsapp (confirmado ao vivo em
-- produção): 'pendente' | 'enviado' | 'falhou' -- sem 'abriu'/'clicou'
-- (rastreamento de abertura/clique é exclusivo de e-mail).
CREATE OR REPLACE FUNCTION public.admin_whatsapp_campaign_health()
RETURNS TABLE (
  sent_24h bigint,
  failed_24h bigint,
  sent_7d bigint,
  failed_7d bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.sent_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE cr.status = 'falhou' AND cr.created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.sent_at > now() - interval '7 days'),
    COUNT(*) FILTER (WHERE cr.status = 'falhou' AND cr.created_at > now() - interval '7 days')
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE c.channel = 'whatsapp';
END;
$$;

REVOKE ALL ON FUNCTION public.admin_whatsapp_campaign_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_whatsapp_campaign_health() TO authenticated;
