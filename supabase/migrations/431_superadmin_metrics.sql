-- Migration 431: SuperAdmin metrics/observability panel.
-- Substitui o papel do Sentry (adiado) com visibilidade real de erro nas
-- Edge Functions + saude operacional (crons/WhatsApp/email/backup) + metricas
-- de negocio ao vivo, tudo restrito a platform_admin.

-- ── platform_error_log ──────────────────────────────────────────────────
CREATE TABLE public.platform_error_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  function_name text NOT NULL,
  error_message text NOT NULL,
  error_context jsonb,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  severity text NOT NULL DEFAULT 'error' CHECK (severity IN ('error', 'warning')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_error_log_created_at_idx ON public.platform_error_log (created_at DESC);
CREATE INDEX platform_error_log_function_created_idx ON public.platform_error_log (function_name, created_at DESC);

ALTER TABLE public.platform_error_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_error_log" ON public.platform_error_log
  FOR SELECT USING (is_platform_admin());

REVOKE ALL ON public.platform_error_log FROM anon, authenticated;
GRANT SELECT ON public.platform_error_log TO authenticated; -- gated by RLS above
GRANT INSERT ON public.platform_error_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.platform_error_log;

-- ── system_backup_log ───────────────────────────────────────────────────
CREATE TABLE public.system_backup_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_type text NOT NULL DEFAULT 'database',
  file_name text NOT NULL,
  file_size_bytes bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('success', 'failed')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX system_backup_log_created_at_idx ON public.system_backup_log (created_at DESC);

ALTER TABLE public.system_backup_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_backup_log" ON public.system_backup_log
  FOR SELECT USING (is_platform_admin());

-- Sem GRANT INSERT pra nenhuma role da API: o script de backup grava direto
-- via psql como superuser (bypassa RLS/grants), nao precisa de chave de API.
REVOKE ALL ON public.system_backup_log FROM anon, authenticated;
GRANT SELECT ON public.system_backup_log TO authenticated; -- gated by RLS acima

-- ── admin_cron_health() ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_cron_health()
RETURNS TABLE (
  jobname text,
  schedule text,
  last_run_at timestamptz,
  last_status text,
  recent_failures int,
  recent_runs int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, cron
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH recent AS (
    SELECT
      j.jobname,
      j.schedule,
      r.status,
      r.start_time,
      ROW_NUMBER() OVER (PARTITION BY j.jobid ORDER BY r.start_time DESC) AS rn
    FROM cron.job j
    LEFT JOIN cron.job_run_details r ON r.jobid = j.jobid
      AND r.start_time > now() - interval '7 days'
  )
  SELECT
    recent.jobname,
    MAX(recent.schedule),
    MAX(recent.start_time) FILTER (WHERE recent.rn = 1),
    (ARRAY_AGG(recent.status ORDER BY recent.start_time DESC))[1],
    COUNT(*) FILTER (WHERE recent.status = 'failed' AND recent.rn <= 20)::int,
    COUNT(*) FILTER (WHERE recent.rn <= 20)::int
  FROM recent
  GROUP BY recent.jobname
  ORDER BY recent.jobname;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_cron_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_cron_health() TO authenticated;

-- ── get_instance_health(): bypass de org pra platform_admin ─────────────
-- admin_whatsapp_health() (abaixo) precisa do score real de saude por
-- instancia, cross-org. get_instance_health() (migration 421) so aceita
-- p_org_id explicito quando current_setting('role')='service_role' — como
-- admin_whatsapp_health() roda como 'authenticated' (chamada via RPC do
-- painel), o bypass hoje nao cobre platform_admin. Corpo identico ao da
-- migration 421, so a condicao de resolucao de org ganha is_platform_admin()
-- como alternativa ao service_role — nao duplica a formula de score (que
-- ja evoluiu em 8 migrations diferentes), so estende quem pode passar
-- p_org_id.
CREATE OR REPLACE FUNCTION public.get_instance_health(p_instance_id uuid, p_org_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_org                    uuid;
  v_status                 text;
  v_connected_at           timestamptz;
  v_warmup_day             int;
  v_warmup_max             int;
  v_daily_sent             int;
  v_effective_max          int;
  v_max_failures           int;
  v_has_error              boolean;
  v_util_pct               numeric;
  v_score                  int := 100;
  v_active_days_7d         int := 0;
  v_recently_reconnected   boolean := false;
  v_sent_7d                int := 0;
  v_replied_7d             int := 0;
  v_reply_rate_pct         numeric := NULL;
  v_delivered_7d           int := 0;
  v_delivery_rate_pct      numeric := NULL;
  v_last_sent_at           timestamptz;
  v_days_since_last_send   numeric := NULL;
  v_midnight_brt_utc       timestamptz;
BEGIN
  IF (current_setting('role', true) = 'service_role' OR public.is_platform_admin())
     AND p_org_id IS NOT NULL THEN
    v_org := p_org_id;
  ELSE
    SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  END IF;

  SELECT status, connected_at
  INTO v_status, v_connected_at
  FROM whatsapp_instances
  WHERE id = p_instance_id AND org_id = v_org;

  IF NOT FOUND THEN RETURN NULL; END IF;

  IF v_status != 'connected' THEN
    RETURN jsonb_build_object(
      'score',                    0,
      'status',                   v_status,
      'warmup_day',               NULL,
      'daily_sent',               0,
      'daily_max',                0,
      'max_consecutive_failures', 0,
      'has_error_campaign',       false,
      'utilization_pct',          0,
      'active_days_7d',           0,
      'recently_reconnected',     false,
      'reply_rate_pct',           NULL,
      'delivery_rate_pct',        NULL,
      'days_since_last_send',     NULL
    );
  END IF;

  v_warmup_day := GREATEST(1,
    (EXTRACT(epoch FROM (now() - v_connected_at)) / 86400)::int + 1
  );

  v_recently_reconnected := (
    v_connected_at IS NOT NULL AND
    v_connected_at > now() - INTERVAL '2 hours'
  );

  v_warmup_max := CASE
    WHEN v_warmup_day = 1        THEN 15
    WHEN v_warmup_day = 2        THEN 25
    WHEN v_warmup_day IN (3, 4)  THEN 50
    WHEN v_warmup_day IN (5, 6)  THEN 80
    WHEN v_warmup_day IN (7, 8)  THEN 150
    WHEN v_warmup_day IN (9, 10) THEN 250
    ELSE 1000
  END;

  v_midnight_brt_utc := (((now() AT TIME ZONE 'America/Sao_Paulo')::date)::text || 'T03:00:00.000Z')::timestamptz;

  SELECT COUNT(*)
  INTO v_daily_sent
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.status IN ('enviado', 'abriu', 'clicou')
    AND cr.sent_at >= v_midnight_brt_utc;

  v_effective_max := v_warmup_max;

  SELECT
    COALESCE(MAX(consecutive_failures), 0),
    COALESCE(BOOL_OR(pause_reason = 'error'), false)
  INTO v_max_failures, v_has_error
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada');

  SELECT COUNT(DISTINCT DATE(cr.sent_at AT TIME ZONE 'America/Sao_Paulo'))::int
  INTO v_active_days_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado'
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  SELECT MAX(cr.sent_at)
  INTO v_last_sent_at
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado';

  IF v_last_sent_at IS NOT NULL THEN
    v_days_since_last_send := EXTRACT(epoch FROM (now() - v_last_sent_at)) / 86400;
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead'),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.replied_at IS NOT NULL)
  INTO v_sent_7d, v_replied_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  IF v_sent_7d >= 10 THEN
    v_reply_rate_pct := ROUND(v_replied_7d::numeric / v_sent_7d * 100, 1);
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.wa_message_id IS NOT NULL),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.wa_message_id IS NOT NULL AND cr.delivered_at IS NOT NULL)
  INTO v_sent_7d, v_delivered_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  IF v_sent_7d >= 10 THEN
    v_delivery_rate_pct := ROUND(v_delivered_7d::numeric / v_sent_7d * 100, 1);
  END IF;

  v_util_pct := CASE
    WHEN v_effective_max > 0
    THEN ROUND(v_daily_sent::numeric / v_effective_max * 100, 1)
    ELSE 0
  END;

  IF v_warmup_day <= 3 THEN
    IF    v_util_pct > 80 THEN v_score := v_score - 20;
    ELSIF v_util_pct > 50 THEN v_score := v_score - 10;
    END IF;
  END IF;

  IF    v_util_pct > 90 THEN v_score := v_score - 20;
  ELSIF v_util_pct > 70 THEN v_score := v_score - 10;
  END IF;

  v_score := v_score - LEAST(v_max_failures * 8, 40);

  IF v_has_error THEN v_score := v_score - 40; END IF;

  IF v_active_days_7d >= 5 THEN
    v_score := v_score - LEAST((v_active_days_7d - 4) * 10, 30);
  END IF;

  IF v_reply_rate_pct IS NOT NULL THEN
    IF    v_reply_rate_pct < 2  THEN v_score := v_score - 25;
    ELSIF v_reply_rate_pct < 5  THEN v_score := v_score - 10;
    END IF;
  END IF;

  IF v_delivery_rate_pct IS NOT NULL THEN
    IF    v_delivery_rate_pct < 60 THEN v_score := v_score - 25;
    ELSIF v_delivery_rate_pct < 80 THEN v_score := v_score - 10;
    END IF;
  END IF;

  v_score := GREATEST(0, LEAST(100, v_score));

  RETURN jsonb_build_object(
    'score',                    v_score,
    'status',                   v_status,
    'warmup_day',               v_warmup_day,
    'daily_sent',               v_daily_sent,
    'daily_max',                v_effective_max,
    'max_consecutive_failures', v_max_failures,
    'has_error_campaign',       v_has_error,
    'utilization_pct',          v_util_pct,
    'active_days_7d',           v_active_days_7d,
    'recently_reconnected',     v_recently_reconnected,
    'reply_rate_pct',           v_reply_rate_pct,
    'delivery_rate_pct',        v_delivery_rate_pct,
    'days_since_last_send',     v_days_since_last_send
  );
END;
$function$;

-- ── admin_whatsapp_health() ──────────────────────────────────────────────
-- Achado (Task 5, verificacao ao vivo): wi.risk_score/wi.warmup_day nao
-- existem como colunas em whatsapp_instances (so risk_profile, um enum
-- texto). O score real de saude ja existe via get_instance_health() —
-- reaproveitado aqui via LATERAL em vez de inventar coluna ou duplicar a
-- formula.
CREATE OR REPLACE FUNCTION public.admin_whatsapp_health()
RETURNS TABLE (
  org_id uuid,
  org_name text,
  instance_name text,
  status text,
  connected_at timestamptz,
  warmup_day int,
  risk_score int,
  messages_today bigint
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
    wi.org_id,
    o.name,
    wi.instance_name,
    wi.status,
    wi.connected_at,
    (health.h->>'warmup_day')::int,
    (health.h->>'score')::int,
    COALESCE((
      SELECT count(*) FROM public.whatsapp_messages wm
      WHERE wm.instance_id = wi.id AND wm.created_at > now() - interval '24 hours'
    ), 0)
  FROM public.whatsapp_instances wi
  JOIN public.organizations o ON o.id = wi.org_id
  LEFT JOIN LATERAL (SELECT public.get_instance_health(wi.id, wi.org_id) AS h) health ON true
  ORDER BY wi.status DESC, o.name;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_whatsapp_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_whatsapp_health() TO authenticated;

-- ── admin_email_health() ─────────────────────────────────────────────────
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
    COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou') AND sent_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE status = 'falhou' AND created_at > now() - interval '24 hours'),
    COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou') AND sent_at > now() - interval '7 days'),
    COUNT(*) FILTER (WHERE status = 'falhou' AND created_at > now() - interval '7 days')
  FROM public.campaign_recipients
  WHERE channel = 'email';
END;
$$;
REVOKE ALL ON FUNCTION public.admin_email_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_email_health() TO authenticated;

-- ── admin_system_stats() ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_system_stats()
RETURNS TABLE (
  db_size_pretty text,
  last_backup_at timestamptz,
  last_backup_status text,
  last_backup_size_bytes bigint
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
    pg_size_pretty(pg_database_size(current_database())),
    b.created_at,
    b.status,
    b.file_size_bytes
  FROM public.system_backup_log b
  ORDER BY b.created_at DESC
  LIMIT 1;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_system_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_system_stats() TO authenticated;

-- ── admin_business_overview() ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_business_overview()
RETURNS TABLE (
  total_leads bigint,
  leads_today bigint,
  total_campaigns bigint,
  campaigns_active bigint,
  per_org jsonb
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
    (SELECT count(*) FROM public.leads),
    (SELECT count(*) FROM public.leads WHERE created_at > now() - interval '24 hours'),
    (SELECT count(*) FROM public.campaigns),
    (SELECT count(*) FROM public.campaigns WHERE status IN ('processando', 'enviando')),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.id,
        'org_name', o.name,
        'total_leads', COALESCE(l.total, 0),
        'leads_today', COALESCE(l.today, 0),
        'total_campaigns', COALESCE(c.total, 0),
        'campaigns_active', COALESCE(c.active, 0)
      ))
      FROM public.organizations o
      LEFT JOIN (
        SELECT org_id, count(*) AS total,
               count(*) FILTER (WHERE created_at > now() - interval '24 hours') AS today
        FROM public.leads GROUP BY org_id
      ) l ON l.org_id = o.id
      LEFT JOIN (
        SELECT org_id, count(*) AS total,
               count(*) FILTER (WHERE status IN ('processando', 'enviando')) AS active
        FROM public.campaigns GROUP BY org_id
      ) c ON c.org_id = o.id
    );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_business_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_business_overview() TO authenticated;
