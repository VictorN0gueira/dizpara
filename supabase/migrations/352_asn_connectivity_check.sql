-- Fase 6.5.1 do plano Anti-ban v3: sonda periódica de conectividade da VPS
-- até endpoints da Meta/WhatsApp — detecta throttling de ASN (rate-limit por
-- ASN, efeito de rede documentado, achado real: chatwoot#13540) antes do
-- cliente perceber instâncias caindo em bloco.
--
-- Tabela infra-wide (não por org/instância — é sobre o IP/ASN da VPS
-- inteira). RLS habilitada sem NENHUMA policy = default-deny total pra
-- authenticated/anon (mesmo padrão de rate_limit_counters, migration 116) —
-- só service_role grava (Edge Function) e só a RPC abaixo, SECURITY
-- DEFINER, expõe um resumo controlado (nunca os detalhes crus).
--
-- Cron + net.http_post: mesmo padrão exato de trigger_whatsapp_groups_sync
-- (327_whatsapp_groups_sync_cron.sql) — Vault secrets storage_supabase_url +
-- internal_function_token, sem criar segredo novo.

BEGIN;

CREATE TABLE IF NOT EXISTS public.asn_connectivity_checks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checked_at  timestamptz NOT NULL DEFAULT now(),
  target      text NOT NULL,
  ok          boolean NOT NULL,
  status_code int,
  latency_ms  int,
  error       text
);

CREATE INDEX IF NOT EXISTS idx_asn_connectivity_checks_checked_at
  ON public.asn_connectivity_checks (checked_at DESC);

ALTER TABLE public.asn_connectivity_checks ENABLE ROW LEVEL SECURITY;
-- Sem nenhuma policy — default-deny pra authenticated/anon. service_role
-- (Edge Function) bypassa RLS normalmente pra INSERT.

-- Resumo controlado pro frontend (Connections.tsx, Fase 6.5.2) distinguir
-- "rede" de "ban": degraded=true quando as checagens mais recentes (últimos
-- 30min) falharam TODAS — uma falha isolada não é throttling, é ruído.
CREATE OR REPLACE FUNCTION public.get_asn_connectivity_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total   int;
  v_ok      int;
  v_last_ok timestamptz;
BEGIN
  SELECT COUNT(*), COUNT(*) FILTER (WHERE ok)
  INTO v_total, v_ok
  FROM asn_connectivity_checks
  WHERE checked_at >= now() - INTERVAL '30 minutes';

  SELECT MAX(checked_at) INTO v_last_ok
  FROM asn_connectivity_checks
  WHERE ok = true;

  RETURN jsonb_build_object(
    'degraded', v_total > 0 AND v_ok = 0,
    'checks_last_30min', v_total,
    'last_ok_at', v_last_ok
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_asn_connectivity_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_asn_connectivity_status() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.trigger_check_asn_connectivity()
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
    RAISE LOG '[check-asn-connectivity] Vault secret "storage_supabase_url" ausente, pulando';
    RETURN;
  END IF;

  IF v_token IS NULL OR length(v_token) = 0 THEN
    RAISE LOG '[check-asn-connectivity] Vault secret "internal_function_token" ausente, pulando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url      := v_url || '/functions/v1/check-asn-connectivity',
    headers  := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body     := '{}'::jsonb
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trigger_check_asn_connectivity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_check_asn_connectivity() TO service_role;

-- A cada 15 minutos — frequente o bastante pra pegar throttling antes do
-- cliente perceber, sem gerar tráfego significativo (2 requests leves/15min).
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-asn-connectivity-check') THEN
    PERFORM cron.unschedule('dizpara-asn-connectivity-check');
  END IF;
  PERFORM cron.schedule(
    'dizpara-asn-connectivity-check',
    '*/15 * * * *',
    'SELECT public.trigger_check_asn_connectivity();'
  );
END $cron_setup$;

COMMIT;
