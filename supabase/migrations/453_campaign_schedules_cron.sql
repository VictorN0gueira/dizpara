-- 453_campaign_schedules_cron.sql
--
-- Liga o motor de recorrência de campanhas (Tarefas 2-6) ao pg_cron: a cada
-- 5 minutos, dispara a Edge Function create-campaign-occurrences, que
-- materializa (via RPC atômica create_campaign_schedule_occurrence, migration
-- 451) toda campaign_schedule vencida.
--
-- trigger_create_campaign_occurrences() segue o mesmo padrão defensivo já
-- usado pelo cron de reconciliação WhatsApp (migration 353/437): lê
-- storage_supabase_url/internal_function_token do Vault e, se qualquer um
-- estiver ausente, faz RETURN silencioso (RAISE LOG, não RAISE EXCEPTION) --
-- um pg_cron job que lança exceção fica marcado como falho no
-- cron.job_run_details, mas não trava o agendamento seguinte; ainda assim,
-- preferimos o mesmo padrão de silêncio das outras funções de trigger pra
-- manter o comportamento consistente entre crons desta base.

CREATE OR REPLACE FUNCTION public.trigger_create_campaign_occurrences()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions, vault
AS $$
DECLARE v_url text; v_token text;
BEGIN
  SELECT decrypted_secret INTO v_url
  FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;

  SELECT decrypted_secret INTO v_token
  FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR v_token IS NULL THEN
    RAISE LOG 'trigger_create_campaign_occurrences: segredo do Vault ausente (storage_supabase_url ou internal_function_token)';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/create-campaign-occurrences',
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
END $$;

GRANT EXECUTE ON FUNCTION public.trigger_create_campaign_occurrences() TO service_role;

-- A cada 5 minutos: schedules podem ter next_run_at em qualquer minuto (o
-- horário é escolhido livremente pelo usuário), então o intervalo precisa
-- ser fino o bastante pra não atrasar visivelmente o disparo.
DO $cron_setup$ BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-create-campaign-occurrences') THEN
    PERFORM cron.unschedule('dizpara-create-campaign-occurrences');
  END IF;
  PERFORM cron.schedule('dizpara-create-campaign-occurrences', '*/5 * * * *',
    'SELECT public.trigger_create_campaign_occurrences();');
END $cron_setup$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Estende o watchdog de saúde de cron (migration 438) pra também vigiar o
-- cron novo acima -- no incidente de 2026-07-22 todos os crons ficaram mudos
-- por 24h porque o Vault tinha URL/token errados, e as funções de trigger
-- falham em silêncio (RETURN, não RAISE EXCEPTION) exatamente como
-- trigger_create_campaign_occurrences() acima.
--
-- ⚠️ CRÍTICO: o corpo abaixo é o corpo INTEIRO já existente em produção da
-- migration 438 (check_wa_reconcile_cron_health(), incluindo a checagem
-- original do cron "dizpara-wa-connection-reconcile"), com apenas um bloco
-- novo ACRESCENTADO antes do fim da função. CREATE OR REPLACE FUNCTION
-- substitui o corpo inteiro -- reescrever só a parte nova apagaria a
-- checagem original silenciosamente (mesmo padrão de incidente documentado
-- na Tarefa 5 sobre plan_resource_limit, migrations 230/417).
CREATE OR REPLACE FUNCTION public.check_wa_reconcile_cron_health()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_last_run           timestamptz;
  v_last_run_schedules timestamptz;
BEGIN
  SELECT max(start_time) INTO v_last_run
  FROM cron.job_run_details
  WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'dizpara-wa-connection-reconcile')
    AND status = 'succeeded';

  IF v_last_run IS NULL OR v_last_run < now() - interval '30 minutes' THEN
    INSERT INTO public.platform_error_log (function_name, error_message, severity)
    VALUES (
      'cron-health-watchdog',
      format(
        'Cron "dizpara-wa-connection-reconcile" não completa com sucesso há mais de 30 minutos (última execução: %s). A reconciliação de status e a limpeza de conexões WhatsApp fantasma podem estar paradas — verifique os segredos do Vault (storage_supabase_url, internal_function_token) e o próprio cron.',
        coalesce(v_last_run::text, 'nunca rodou')
      ),
      'warning'
    );
  END IF;

  -- ── Checagem nova: cron do motor de recorrência de campanhas ────────────
  SELECT max(start_time) INTO v_last_run_schedules
  FROM cron.job_run_details
  WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'dizpara-create-campaign-occurrences')
    AND status = 'succeeded';

  IF v_last_run_schedules IS NULL OR v_last_run_schedules < now() - interval '30 minutes' THEN
    INSERT INTO public.platform_error_log (function_name, error_message, severity)
    VALUES (
      'cron-health-watchdog',
      format(
        'Cron "dizpara-create-campaign-occurrences" não completa com sucesso há mais de 30 minutos (última execução: %s). A geração de ocorrências de campanhas recorrentes pode estar parada — verifique os segredos do Vault (storage_supabase_url, internal_function_token) e o próprio cron.',
        coalesce(v_last_run_schedules::text, 'nunca rodou')
      ),
      'warning'
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.check_wa_reconcile_cron_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_wa_reconcile_cron_health() TO service_role;
