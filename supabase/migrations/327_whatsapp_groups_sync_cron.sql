-- Fase 9 da auditoria completa (2026-07-30, continuação): sincronização de
-- grupos de WhatsApp era 100% manual (botão "Atualizar grupos") — metadados
-- (participantes, admins, foto, grupos removidos) desatualizavam indefinidamente
-- entre cliques. Usuário escolheu cron diário (via AskUserQuestion, dado o custo
-- recorrente de chamadas à API da Evolution por instância conectada).
--
-- Mesmo padrão de 212_weekly_report.sql (storage_supabase_url + internal_function_token,
-- ambos já existentes no Vault e reutilizados por dezenas de crons) — não precisa
-- criar nenhum secret novo.

CREATE OR REPLACE FUNCTION public.trigger_whatsapp_groups_sync()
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
    RAISE LOG '[whatsapp-groups-sync] Vault secret "storage_supabase_url" ausente, pulando';
    RETURN;
  END IF;

  IF v_token IS NULL OR length(v_token) = 0 THEN
    RAISE LOG '[whatsapp-groups-sync] Vault secret "internal_function_token" ausente, pulando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url      := v_url || '/functions/v1/run-whatsapp-groups-sync',
    headers  := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body     := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trigger_whatsapp_groups_sync() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_whatsapp_groups_sync() TO service_role;

-- Todo dia às 09:00 UTC (06:00 BRT) — fora do horário comercial, mesma lógica
-- de horário baixo já usada pelo weekly-report (segunda 12:00 UTC / 09:00 BRT).
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-whatsapp-groups-sync') THEN
    PERFORM cron.unschedule('dizpara-whatsapp-groups-sync');
  END IF;
  PERFORM cron.schedule(
    'dizpara-whatsapp-groups-sync',
    '0 9 * * *',
    'SELECT public.trigger_whatsapp_groups_sync();'
  );
END $cron_setup$;
