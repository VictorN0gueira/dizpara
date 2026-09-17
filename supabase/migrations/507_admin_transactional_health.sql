-- Migration 507 — RPC agregadora pro card "Transacional" de /admin/sistema,
-- lendo transactional_send_log (migration 506). Espelha exatamente
-- admin_email_health() (migration 432), só trocando a fonte e acrescentando
-- o parâmetro p_channel pra servir os dois cards (e-mail e WhatsApp) com a
-- mesma função.
CREATE OR REPLACE FUNCTION public.admin_transactional_health(p_channel text)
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

  IF p_channel NOT IN ('email', 'whatsapp') THEN
    RAISE EXCEPTION 'Canal inválido: %', p_channel;
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*) FILTER (WHERE tsl.status = 'sent'   AND tsl.created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE tsl.status = 'failed'  AND tsl.created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE tsl.status = 'sent'   AND tsl.created_at > now() - interval '7 days'),
    COUNT(*) FILTER (WHERE tsl.status = 'failed'  AND tsl.created_at > now() - interval '7 days')
  FROM public.transactional_send_log tsl
  WHERE tsl.channel = p_channel;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_transactional_health(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_transactional_health(text) TO authenticated;
