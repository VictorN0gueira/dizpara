-- Correção pós-plano Anti-ban v3 (2026-07-31): reconciliação periódica do
-- status real de conexão WhatsApp — achado em produção: a detecção de queda
-- era 100% reativa (webhook CONNECTION_UPDATE, ou o cliente abrir
-- "Conexões", ou uma campanha ativa tentar enviar). Duas instâncias reais
-- caíram — uma há quase 24h — sem nenhuma notificação, e o painel admin
-- (mesmo campo stale) também mostrou "conectado".
--
-- Cron + net.http_post: mesmo padrão exato de trigger_check_asn_connectivity
-- (352_asn_connectivity_check.sql) — Vault secrets storage_supabase_url +
-- internal_function_token, sem criar segredo novo.

BEGIN;

CREATE OR REPLACE FUNCTION public.trigger_check_wa_connections()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, vault
AS $$
DECLARE
  v_url   text;
  v_token text;
BEGIN
  SELECT decrypted_secret INTO v_url
  FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;

  SELECT decrypted_secret INTO v_token
  FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR length(v_url) = 0 THEN
    RAISE LOG '[check-wa-connections] Vault secret "storage_supabase_url" ausente, pulando';
    RETURN;
  END IF;

  IF v_token IS NULL OR length(v_token) = 0 THEN
    RAISE LOG '[check-wa-connections] Vault secret "internal_function_token" ausente, pulando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url      := v_url || '/functions/v1/check-wa-connections',
    headers  := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body     := '{}'::jsonb
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trigger_check_wa_connections() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_check_wa_connections() TO service_role;

-- A cada 10 minutos — frequente o bastante pra não deixar uma queda real
-- silenciosa por horas, sem gerar tráfego significativo (1 chamada bulk ao
-- Evolution cobre todas as instâncias, não N chamadas).
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-wa-connection-reconcile') THEN
    PERFORM cron.unschedule('dizpara-wa-connection-reconcile');
  END IF;
  PERFORM cron.schedule(
    'dizpara-wa-connection-reconcile',
    '*/10 * * * *',
    'SELECT public.trigger_check_wa_connections();'
  );
END $cron_setup$;

COMMIT;
