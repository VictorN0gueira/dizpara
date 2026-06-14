-- ─────────────────────────────────────────────────────────────────────────────
-- 192: Cron do Radar de Oportunidades
--
-- Agenda a varredura dos monitores. Roda a cada 30 min e processa um pequeno
-- batch de monitores "vencidos" (next_scan_at <= now). Cada monitor só fica
-- vencido 1x/semana (run-radar-scans avança next_scan_at +7d), então a frequência
-- alta apenas distribui a carga — não varre o mesmo monitor toda meia hora.
--
-- Segredo: lido do Vault em runtime (sem secret no arquivo de migration nem no
-- cron.job.command visível). A função trigger_radar_scans() lê o
-- internal_function_token do Vault e chama a edge function. run-radar-scans está
-- com verify_jwt=false no config.toml e valida o X-Internal-Token internamente.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.trigger_radar_scans()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- A URL do projeto Supabase é PÚBLICA (aparece no frontend) — não é segredo,
  -- por isso fica hardcoded. Antes era lida do Vault ('storage_supabase_url'),
  -- mas esse valor vive em _system_config (não no Vault) → vinha NULL e o cron
  -- fazia RETURN silencioso sem nunca chamar a varredura.
  v_url    text := 'https://ekexwfgkvimblauzuybn.supabase.co';
  v_secret text;
BEGIN
  -- CRON_SECRET do projeto guardado no Vault (mesmo segredo do env CRON_SECRET
  -- que run-radar-scans valida). Enviado no Authorization; o gateway aceita por
  -- run-radar-scans estar com verify_jwt=false.
  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'radar_cron_secret' LIMIT 1;

  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_radar_scans] Vault sem radar_cron_secret';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/run-radar-scans',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body    := '{"cron": true}'::jsonb
  );
END;
$$;

DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-run-radar-scans'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'dizpara-run-radar-scans',
  '*/30 * * * *',
  $cron_cmd$ SELECT public.trigger_radar_scans(); $cron_cmd$
);
