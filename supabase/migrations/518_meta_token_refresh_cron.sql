-- Migration 518 — cron diário de renovação do token de acesso da Meta
-- (WhatsApp API Oficial, Fase 1). Mesmo padrão exato de
-- trigger_billing_snapshot (migration 498): lê cron_secret/URL do Vault,
-- chama a Edge Function via net.http_post com Bearer cron_secret.
--
-- Token do System User criado pela Embedded Signup Configuration expira em
-- 60 dias (não é permanente -- Meta não permite token permanente pra
-- acessar WABA de terceiro). meta-token-refresh renova qualquer instância
-- vencendo em até 10 dias; se este cron parar de rodar por mais de 50 dias
-- (10 dias de margem + 60 de validade - já teria renovado antes), a
-- conexão do cliente expira e ele precisa refazer o Embedded Signup.
CREATE OR REPLACE FUNCTION public.trigger_meta_token_refresh()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    RAISE WARNING '[trigger_meta_token_refresh] Vault sem storage_supabase_url — abortando';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;
  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_meta_token_refresh] Vault sem cron_secret — abortando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/meta-token-refresh',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body    := '{"cron": true}'::jsonb
  );
END;
$$;

-- REVOKE nomeia as 3 roles explicitamente (PUBLIC, anon, authenticated) --
-- CLAUDE.md documenta que "REVOKE ... FROM PUBLIC" sozinho já foi um no-op
-- real neste projeto (ALTER DEFAULT PRIVILEGES concede EXECUTE direto pra
-- anon/authenticated, não via o pseudo-role PUBLIC). Só service_role recebe
-- GRANT -- esta função só deve ser acionada pelo cron.
REVOKE ALL ON FUNCTION public.trigger_meta_token_refresh() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_meta_token_refresh() TO service_role;

-- 04:40 UTC — janela de baixo tráfego, antes do billing-snapshot (05:10
-- UTC, migration 498) e do cleanup de dados (06:30 UTC) — evita
-- concorrência com os outros crons diários do sistema.
--
-- Busca o jobid por nome antes de reagendar -- NUNCA cron.unschedule('nome'
-- text): esse overload filtra por username = current_user internamente, e
-- todo cron job deste projeto foi criado com username='postgres' enquanto
-- migrations são aplicadas via SSH como supabase_admin -- é um no-op
-- silencioso documentado no CLAUDE.md (achado real na migration 494/499).
-- cron.unschedule(jobid bigint) não tem esse problema.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-meta-token-refresh';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-meta-token-refresh',
  '40 4 * * *',
  $cron_cmd$ SELECT public.trigger_meta_token_refresh(); $cron_cmd$
);
