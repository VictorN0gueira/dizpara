-- 600: os alertas dos watchdogs de cron passam a mostrar horário de BRASÍLIA (pedido do dono em 2026-10-05: "o nosso sistema
-- deve seguir o horario padrao de Brasilia ... para nao ficar padrao internacional").
--
-- Antes, a mensagem gravada em platform_error_log e na notificação dos admins interpolava `timestamptz::text`, que sai no fuso da
-- sessão (+00): "última execução: 2026-10-05 02:22:16.643441+00". Agora sai "05/10/2026 00:22 BRT".
--
-- Funções reescritas (as três que montam alerta com horário), SEMPRE a partir da definição VIVA (pg_get_functiondef), nunca de
-- migration antiga — a `check_wa_reconcile_cron_health` viva já tem a checagem do motor de recorrência que a migration 438 não
-- tem; reescrever da 438 apagaria essa lógica (a armadilha documentada no CLAUDE.md):
--   * check_wa_reconcile_cron_health()            (438 + checagem de recorrência acrescentada depois)
--   * check_meta_token_refresh_cron_health()      (544)
--   * check_reconcile_subscriptions_cron_health() (598)
-- A ÚNICA mudança em cada uma é `v_xxx::text` -> `public.fmt_brt(v_xxx)`. Cron jobs, limiares, deduplicação e destinatários
-- não mudam. Idempotente.

CREATE OR REPLACE FUNCTION public.fmt_brt(p_ts timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT to_char(p_ts AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || ' BRT'
$$;

COMMENT ON FUNCTION public.fmt_brt(timestamptz) IS
  'Formata um instante em horario de Brasilia (America/Sao_Paulo) como dd/mm/aaaa hh:mm BRT. NULL -> NULL. Usada nas mensagens de alerta (migration 600); nunca interpolar timestamptz::text em texto que alguem le (sai em UTC).';

REVOKE ALL ON FUNCTION public.fmt_brt(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fmt_brt(timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.check_wa_reconcile_cron_health()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        coalesce(public.fmt_brt(v_last_run), 'nunca rodou')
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
        coalesce(public.fmt_brt(v_last_run_schedules), 'nunca rodou')
      ),
      'warning'
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_meta_token_refresh_cron_health()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_last_success  timestamptz;
  v_last_run      timestamptz;
  v_last_error    text;
  v_dedup_since   timestamptz := now() - interval '24 hours';
  v_admin_org     record;
BEGIN
  SELECT last_success_at, last_run_at, last_error
    INTO v_last_success, v_last_run, v_last_error
  FROM public.cron_job_heartbeats
  WHERE job_name = 'meta-token-refresh';

  -- Saudável: já teve sucesso há menos de 30h. Cobre tanto "nunca rodou"
  -- (linha ausente -- v_last_success fica NULL) quanto "roda mas sempre
  -- falha" (v_last_success NULL ou velho demais mesmo com last_run_at
  -- recente).
  IF v_last_success IS NOT NULL AND v_last_success > now() - interval '30 hours' THEN
    RETURN;
  END IF;

  INSERT INTO public.platform_error_log (function_name, error_message, severity)
  VALUES (
    'meta-token-refresh-cron-watchdog',
    format(
      'Cron "meta-token-refresh" sem execução bem-sucedida há mais de 30h (última execução: %s, último sucesso: %s, último erro registrado: %s). Conexões WhatsApp oficial (Meta) podem perder o token de acesso sem aviso -- verifique o job "dizpara-meta-token-refresh", os segredos do Vault (storage_supabase_url, cron_secret) e os logs da Edge Function meta-token-refresh.',
      coalesce(public.fmt_brt(v_last_run), 'nunca rodou'),
      coalesce(public.fmt_brt(v_last_success), 'nunca teve sucesso'),
      coalesce(v_last_error, 'nenhum registrado')
    ),
    'warning'
  );

  -- Notificação ATIVA pros platform_admins (não só passiva via
  -- /admin/sistema) -- mesmo padrão de dedup de
  -- notifyPlatformAdminsOfUnrecognizedAccountEvent, adaptado pro CHECK real
  -- de category (ver comentário no topo deste arquivo).
  FOR v_admin_org IN
    SELECT DISTINCT p.org_id
    FROM public.platform_admins pa
    JOIN public.profiles p ON p.id = pa.user_id
    WHERE p.org_id IS NOT NULL
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications
      WHERE org_id = v_admin_org.org_id
        AND category = 'whatsapp'
        AND metadata->>'alert_type' = 'meta_token_refresh_cron_stale'
        AND created_at >= v_dedup_since
    ) THEN
      INSERT INTO public.notifications (org_id, title, body, type, link, category, metadata)
      VALUES (
        v_admin_org.org_id,
        'Cron de renovação de token Meta sem execução recente',
        format(
          'O cron "meta-token-refresh" (renovação de token de WhatsApp oficial) não registra sucesso há mais de 30h -- última execução: %s. O token de acesso expira em até 60 dias; aja antes que alguma conexão perca o token sem aviso.',
          coalesce(public.fmt_brt(v_last_run), 'nunca rodou')
        ),
        'error',
        '/admin/sistema',
        'whatsapp',
        jsonb_build_object('alert_type', 'meta_token_refresh_cron_stale')
      );
    END IF;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_reconcile_subscriptions_cron_health()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        coalesce(public.fmt_brt(v_last_run), 'nunca rodou'),
        coalesce(public.fmt_brt(v_last_success), 'nunca teve sucesso'),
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
          coalesce(public.fmt_brt(v_last_run), 'nunca rodou')
        ),
        'error',
        '/admin/sistema',
        'sistema',
        jsonb_build_object('alert_type', 'reconcile_subscriptions_cron_stale')
      );
    END IF;
  END LOOP;
END;
$function$;

-- CREATE OR REPLACE preserva o dono e as permissões; reafirma o fechamento nomeando as 3 roles (CLAUDE.md).
REVOKE ALL ON FUNCTION public.check_wa_reconcile_cron_health()            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_meta_token_refresh_cron_health()      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_reconcile_subscriptions_cron_health() FROM PUBLIC, anon, authenticated;

DO $verify$
DECLARE
  v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.check_wa_reconcile_cron_health()',
    'public.check_meta_token_refresh_cron_health()',
    'public.check_reconcile_subscriptions_cron_health()',
    'public.fmt_brt(timestamptz)'
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('public', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'brasilia 600: % ainda executável por anon/authenticated/public', v_fn;
    END IF;
  END LOOP;

  -- Nenhuma das três pode voltar a interpolar timestamptz cru, e todas têm que usar o helper.
  IF EXISTS (
    SELECT 1 FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('check_wa_reconcile_cron_health', 'check_meta_token_refresh_cron_health', 'check_reconcile_subscriptions_cron_health')
       AND (prosrc ~ 'v_last_[a-z_]+::text' OR prosrc NOT LIKE '%fmt_brt%')
  ) THEN
    RAISE EXCEPTION 'brasilia 600: alguma função de watchdog ainda formata horário cru ou não usa fmt_brt';
  END IF;

  -- A lógica acrescentada depois da 438 não pode ter sido perdida na reescrita.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace AND proname = 'check_wa_reconcile_cron_health'
       AND prosrc LIKE '%dizpara-create-campaign-occurrences%'
  ) THEN
    RAISE EXCEPTION 'brasilia 600: check_wa_reconcile_cron_health perdeu a checagem de recorrência de campanhas';
  END IF;

  IF public.fmt_brt('2026-10-05 03:00:00+00'::timestamptz) <> '05/10/2026 00:00 BRT'
     OR public.fmt_brt('2026-10-05 02:59:00+00'::timestamptz) <> '04/10/2026 23:59 BRT'
     OR public.fmt_brt(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'brasilia 600: fmt_brt devolveu valor inesperado';
  END IF;
END
$verify$;
