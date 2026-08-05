-- Achado real (2026-08-05): o cron de reconciliação/prune do WhatsApp
-- (dizpara-wa-connection-reconcile, migration 353/437) já ficou parado
-- silenciosamente antes nesta VPS por causa de segredos do Vault errados
-- (incidente documentado na sessão de 2026-07-22) — sem nenhum aviso.
--
-- Este watchdog é DELIBERADAMENTE independente do cron que ele observa: não
-- usa Vault, não usa net.http_post, só lê cron.job_run_details (metadado do
-- próprio pg_cron) e escreve direto em platform_error_log. Isso reduz a
-- superfície de falha do watchdog em si ao mínimo possível — só para de
-- funcionar se o pg_cron inteiro parar (uma falha muito mais rara e básica
-- do que um segredo específico ficar errado).
--
-- Escopado só ao cron de reconciliação do WhatsApp (não generalizado pra
-- todos os crons): outros crons deste sistema rodam em intervalos bem
-- diferentes (alguns diários), então um limiar único de "sem execução há
-- 30min" geraria falso alarme pra eles.
CREATE OR REPLACE FUNCTION public.check_wa_reconcile_cron_health()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_last_run timestamptz;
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
END;
$$;

REVOKE ALL ON FUNCTION public.check_wa_reconcile_cron_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_wa_reconcile_cron_health() TO service_role;

-- A cada 30 minutos: frequente o bastante pra avisar bem antes de virar um
-- silêncio de horas (como no incidente de 2026-07-22), sem gerar ruído —
-- o cron observado roda a cada 10min, então 30min já cobre 2 falhas seguidas.
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-cron-health-watchdog') THEN
    PERFORM cron.unschedule('dizpara-cron-health-watchdog');
  END IF;
  PERFORM cron.schedule(
    'dizpara-cron-health-watchdog',
    '*/30 * * * *',
    'SELECT public.check_wa_reconcile_cron_health();'
  );
END $cron_setup$;
