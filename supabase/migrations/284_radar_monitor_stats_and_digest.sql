-- Radar de Oportunidades 2.0 — Fase 2, Task 2.2: insights por monitor + digest semanal.
--
-- radar_monitor_stats(): agrega leads por monitor x radar_status, pro card de
-- cada monitor e o resumo do topo em Radar.tsx. SECURITY INVOKER (não DEFINER) —
-- roda com o RLS/JWT de quem chama, filtra explicitamente por my_org_id() por
-- clareza (RLS de leads já garante o isolamento de qualquer forma).
CREATE OR REPLACE FUNCTION public.radar_monitor_stats()
RETURNS TABLE (
  monitor_id  uuid,
  found       int,
  accepted    int,
  archived    int,
  pending     int,
  accept_rate numeric
)
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = public
AS $$
  SELECT
    l.radar_monitor_id,
    count(*)::int,
    count(*) FILTER (WHERE l.radar_status = 'aceito')::int,
    count(*) FILTER (WHERE l.radar_status = 'arquivado')::int,
    count(*) FILTER (WHERE l.radar_status = 'pendente')::int,
    round(
      count(*) FILTER (WHERE l.radar_status = 'aceito')::numeric
      / GREATEST(1, count(*) FILTER (WHERE l.radar_status IN ('aceito', 'arquivado')))
      * 100, 1)
  FROM public.leads l
  WHERE l.radar_monitor_id IS NOT NULL
    AND l.org_id = public.my_org_id()
  GROUP BY l.radar_monitor_id;
$$;

GRANT EXECUTE ON FUNCTION public.radar_monitor_stats() TO authenticated;

-- Cron do digest semanal (mesmo padrão de trigger_radar_scans/trigger_weekly_report):
-- lê storage_supabase_url + internal_function_token do vault (já existentes,
-- reusados por várias functions) — nenhum vault secret novo precisa ser criado.
CREATE OR REPLACE FUNCTION public.trigger_radar_digest()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   text;
  v_token text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR v_token IS NULL THEN
    RAISE WARNING '[trigger_radar_digest] Vault sem storage_supabase_url/internal_function_token — abortando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/send-radar-digest',
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_token),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_radar_digest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_radar_digest() TO service_role;

-- Toda segunda-feira, 12:10 UTC (09:10 BRT) — 10 min depois do weekly-report (212)
-- pra não competir pelo mesmo worker do pg_net.
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-radar-digest') THEN
    PERFORM cron.unschedule('dizpara-radar-digest');
  END IF;
  PERFORM cron.schedule(
    'dizpara-radar-digest',
    '10 12 * * 1',
    'SELECT public.trigger_radar_digest();'
  );
END $cron_setup$;
