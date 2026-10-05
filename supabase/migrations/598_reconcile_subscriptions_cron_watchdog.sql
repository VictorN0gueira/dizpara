-- 598: watchdog do cron `reconcile-subscriptions` (achado MEDIUM da 2ª revisão independente da Fase C, 2026-10-05).
--
-- A reconciliação (migration 596) é a rede de segurança para webhook do Stripe perdido — e ficava SEM rede de
-- segurança ela mesma: o pg_cron só ENFILEIRA a chamada (`net.http_post` é assíncrono), então o painel mostra
-- "Sucesso" mesmo se a Edge Function responder 403 (INTERNAL_FUNCTION_TOKEN do container divergiu do Vault depois de
-- uma rotação), 503 (env ausente) ou 429. Nesses caminhos a função nem chega a rodar e nada era registrado: o mesmo
-- tipo de silêncio que ela existe para pegar.
--
-- Desenho (mesmo espírito das migrations 438 e 544, e reaproveitando a tabela `cron_job_heartbeats` da 544):
--   1. A própria Edge Function grava o heartbeat a cada execução que de fato roda (`last_success_at` quando o Stripe
--      respondeu e a execução não foi abortada pelo disjuntor). Os caminhos que não chegam a rodar NÃO gravam nada
--      de propósito: a AUSÊNCIA de sucesso é o sinal, e é o único que cobre o caso em que a função nem consegue se
--      autenticar.
--   2. Este watchdog é só SQL (sem Vault, sem net.http_post, sem Edge Function): lê o heartbeat e alerta se passou de
--      2 h sem sucesso (o cron roda a cada 30 min: são 4 execuções seguidas perdidas). Alerta em duas camadas:
--      linha `warning` em platform_error_log (1 a cada 6 h enquanto durar) e notificação ativa aos platform admins
--      (dedup de 24 h).
--   3. SEMENTE: a primeira vez que o watchdog existe não há heartbeat; sem a semente ele gritaria "nunca rodou" antes
--      de a função (recém-deployada) ter a chance de rodar. A semente marca `last_success_at = now()` = início da
--      vigilância, ou seja, 2 h de carência. ON CONFLICT DO NOTHING: se a função já gravou o heartbeat real, ele fica.
--
-- Agendamento por `jobid` (NUNCA `cron.unschedule('nome')`: no-op silencioso neste projeto, ver migrations 494/499),
-- e conferido no fim: exatamente 1 job com este nome.

INSERT INTO public.cron_job_heartbeats (job_name, last_success_at, last_run_summary)
VALUES (
  'reconcile-subscriptions',
  now(),
  jsonb_build_object('seed', 'migration 598 (início da vigilância; ainda sem execução real)')
)
ON CONFLICT (job_name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.check_reconcile_subscriptions_cron_health()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_last_success timestamptz;
  v_last_run     timestamptz;
  v_last_error   text;
  v_admin_org    record;
BEGIN
  SELECT last_success_at, last_run_at, last_error
    INTO v_last_success, v_last_run, v_last_error
    FROM public.cron_job_heartbeats
   WHERE job_name = 'reconcile-subscriptions';

  -- Saudável: houve sucesso nas últimas 2 h. Cobre "nunca rodou" (linha ausente => NULL) e "roda mas sempre falha".
  IF v_last_success IS NOT NULL AND v_last_success > now() - interval '2 hours' THEN
    RETURN;
  END IF;

  -- Camada passiva (/admin/sistema): no máximo 1 linha a cada 6 h, para não encher uma tabela sem expiração.
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_error_log
     WHERE function_name = 'reconcile-subscriptions-cron-watchdog'
       AND created_at > now() - interval '6 hours'
  ) THEN
    INSERT INTO public.platform_error_log (function_name, error_message, severity)
    VALUES (
      'reconcile-subscriptions-cron-watchdog',
      format(
        'Cron "reconcile-subscriptions" sem execução bem-sucedida há mais de 2 h (última execução: %s, último sucesso: %s, último erro registrado: %s). A rede de segurança contra webhook do Stripe perdido pode estar parada: confira se INTERNAL_FUNCTION_TOKEN do container bate com o Vault (403), se a chave do Stripe é válida e o resultado em net._http_response.',
        coalesce(v_last_run::text, 'nunca rodou'),
        coalesce(v_last_success::text, 'nunca teve sucesso'),
        coalesce(v_last_error, 'nenhum registrado')
      ),
      'warning'
    );
  END IF;

  -- Camada ativa: sino dos platform admins, com dedup de 24 h. categoria 'sistema' é aceita pelo CHECK de
  -- notifications.category ('leads','campanhas','whatsapp','billing','sistema').
  FOR v_admin_org IN
    SELECT DISTINCT p.org_id
      FROM public.platform_admins pa
      JOIN public.profiles p ON p.id = pa.user_id
     WHERE p.org_id IS NOT NULL
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications
       WHERE org_id = v_admin_org.org_id
         AND category = 'sistema'
         AND metadata->>'alert_type' = 'reconcile_subscriptions_cron_stale'
         AND created_at >= now() - interval '24 hours'
    ) THEN
      INSERT INTO public.notifications (org_id, title, body, type, link, category, metadata)
      VALUES (
        v_admin_org.org_id,
        'Reconciliação de assinaturas sem execução recente',
        format(
          'O cron "reconcile-subscriptions" (rede de segurança contra webhook do Stripe perdido) não registra sucesso há mais de 2 h — última execução: %s. Confira /admin/sistema.',
          coalesce(v_last_run::text, 'nunca rodou')
        ),
        'error',
        '/admin/sistema',
        'sistema',
        jsonb_build_object('alert_type', 'reconcile_subscriptions_cron_stale')
      );
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.check_reconcile_subscriptions_cron_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_reconcile_subscriptions_cron_health() TO service_role;

-- De hora em hora, no minuto 20 (a execução do cron observado é em :00 e :30 e termina em segundos).
DO $cron_setup$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-reconcile-subscriptions-watchdog';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END
$cron_setup$;

SELECT cron.schedule(
  'dizpara-reconcile-subscriptions-watchdog',
  '20 * * * *',
  $cron_cmd$ SELECT public.check_reconcile_subscriptions_cron_health(); $cron_cmd$
);

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.check_reconcile_subscriptions_cron_health()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.check_reconcile_subscriptions_cron_health()', 'EXECUTE')
     OR has_function_privilege('public', 'public.check_reconcile_subscriptions_cron_health()', 'EXECUTE') THEN
    RAISE EXCEPTION 'watchdog 598: função ainda executável por anon/authenticated/public';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'dizpara-reconcile-subscriptions-watchdog') <> 1 THEN
    RAISE EXCEPTION 'watchdog 598: esperava exatamente 1 job "dizpara-reconcile-subscriptions-watchdog" no cron.job';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cron_job_heartbeats WHERE job_name = 'reconcile-subscriptions') THEN
    RAISE EXCEPTION 'watchdog 598: heartbeat (semente) ausente';
  END IF;
END
$verify$;
