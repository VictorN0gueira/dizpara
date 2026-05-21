-- Migration 041: Limite diário para email + auto-resume de campanhas pausadas por limite diário
--
-- O que muda:
-- 1. pause_reason: distingue "pausado pelo usuário" de "pausado por limite diário/erro"
--    Apenas campanhas com pause_reason = 'daily_limit' são retomadas automaticamente.
-- 2. sent_today_date: detecta troca de dia — edge functions resetam sent_today=0
--    automaticamente quando detectam uma data nova, sem precisar de cron separado.
-- 3. resume_campaign RPC: limpa pause_reason ao retomar (manual ou auto).
-- 4. trigger_auto_resume_campaigns(): chamada pelo pg_cron às 03:05 UTC (00:05 BRT)
--    via net.http_post para a edge function auto-resume-campaigns.
--    Vault secret necessário: 'auto_resume_url' = URL da edge function
--    (ex: https://<ref>.supabase.co/functions/v1/auto-resume-campaigns)
--    O secret 'internal_function_token' já existe (criado na migration 032).

-- ============================================================
-- 1. Novas colunas em campaigns
-- ============================================================

-- Motivo da pausa: null = não pausada, 'user' = pausada pelo usuário,
-- 'daily_limit' = limite diário atingido (auto-resume elegível),
-- 'rate_limit' = limite do provedor de email/WhatsApp,
-- 'error' = erro crítico (instância WA desconectada, etc.)
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS pause_reason TEXT
  CHECK (pause_reason IS NULL OR pause_reason IN ('user', 'daily_limit', 'rate_limit', 'error'));

-- Data em que sent_today foi resetado pela última vez.
-- Edge functions comparam com CURRENT_DATE para resetar sent_today automaticamente
-- quando o dia virar — sem depender de cron para o reset do contador.
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS sent_today_date DATE;

-- ============================================================
-- 2. Atualizar resume_campaign para limpar pause_reason
-- ============================================================

CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status
  FROM public.campaigns
  WHERE id = p_id AND org_id = public.my_org_id();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
  SET status = 'enviando',
      pause_reason = NULL
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;

-- ============================================================
-- 3. Função chamada pelo pg_cron para disparar o auto-resume
-- ============================================================
-- Chama a edge function auto-resume-campaigns via HTTP (pg_net).
-- A edge function encontra as campanhas com pause_reason='daily_limit',
-- reseta os contadores e chama send-email / send-whatsapp para cada uma.
--
-- Vault secrets necessários (criar via: select vault.create_secret('<val>', '<name>')):
--   'auto_resume_url'        = https://<ref>.supabase.co/functions/v1/auto-resume-campaigns
--   'internal_function_token' = já existe (migration 032)

CREATE OR REPLACE FUNCTION public.trigger_auto_resume_campaigns()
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
  FROM vault.decrypted_secrets WHERE name = 'auto_resume_url' LIMIT 1;

  SELECT decrypted_secret INTO v_token
  FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR length(v_url) = 0 THEN
    RAISE EXCEPTION 'Vault secret "auto_resume_url" ausente. Crie via: select vault.create_secret(''<url>'', ''auto_resume_url'');';
  END IF;
  IF v_token IS NULL OR length(v_token) = 0 THEN
    RAISE EXCEPTION 'Vault secret "internal_function_token" ausente (migration 032).';
  END IF;

  PERFORM net.http_post(
    url    := v_url,
    headers := jsonb_build_object(
      'Content-Type',    'application/json',
      'X-Internal-Token', v_token
    ),
    body   := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.trigger_auto_resume_campaigns() TO service_role;

-- ============================================================
-- 4. Cron job — 03:05 UTC = 00:05 BRT (meia-noite de Brasília)
-- ============================================================

DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'auto-resume-daily-campaigns') THEN
    PERFORM cron.unschedule('auto-resume-daily-campaigns');
  END IF;
  PERFORM cron.schedule(
    'auto-resume-daily-campaigns',
    '5 3 * * *',
    'SELECT public.trigger_auto_resume_campaigns();'
  );
END $cron_setup$;
