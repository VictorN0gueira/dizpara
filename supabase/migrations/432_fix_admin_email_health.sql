-- Fix (verificacao ao vivo pos-deploy da migration 431): admin_email_health()
-- referenciava campaign_recipients.channel, coluna que nao existe nessa
-- tabela (confirmado via \d campaign_recipients em producao). O canal
-- ('email'/'whatsapp') e uma coluna de campaigns, nao de campaign_recipients
-- — mesmo padrao ja usado em channel_best_send_hour() (migration 267):
-- filtrar por c.channel via JOIN com campaigns.

CREATE OR REPLACE FUNCTION public.admin_email_health()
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
    COUNT(*) FILTER (WHERE cr.status IN ('enviado', 'abriu', 'clicou') AND cr.sent_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE cr.status = 'falhou' AND cr.created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE cr.status IN ('enviado', 'abriu', 'clicou') AND cr.sent_at > now() - interval '7 days'),
    COUNT(*) FILTER (WHERE cr.status = 'falhou' AND cr.created_at > now() - interval '7 days')
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE c.channel = 'email';
END;
$$;
REVOKE ALL ON FUNCTION public.admin_email_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_email_health() TO authenticated;
