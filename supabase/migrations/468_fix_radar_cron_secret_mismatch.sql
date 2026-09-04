-- Migration 468 — Corrige o segredo errado usado por trigger_radar_scans(),
-- que deixava o cron do Radar de Oportunidades (dizpara-run-radar-scans,
-- a cada 30min) falhando com 401 Unauthorized em TODA execução, desde a
-- criação da função (migration 192).
--
-- Achado real (2026-09-04, investigação de "verifique o Radar de
-- Oportunidades"): trigger_radar_scans() lê o Vault secret
-- 'radar_cron_secret' e manda como Bearer, mas run-radar-scans/index.ts
-- valida contra a env var CRON_SECRET — cujo valor real bate com o Vault
-- secret 'cron_secret' (confirmado via hash SHA-256 batendo entre os dois),
-- NÃO com 'radar_cron_secret' (hash diferente — nunca foi setado com o
-- valor certo). A função irmã trigger_blog_post(), no MESMO arquivo da
-- migration 230, já usa 'cron_secret' corretamente — trigger_radar_scans()
-- divergiu (bug de copiar-e-colar) e ninguém notou porque radar_monitors
-- está vazia em produção (nenhum cliente configurou o Radar ainda), então
-- o 401 nunca teve nenhum sintoma visível.
--
-- Confirmado ao vivo: chamar trigger_radar_scans() diretamente devolve
-- {"error":"Unauthorized"} (401) em net._http_response. Fix: usa
-- 'cron_secret' (o mesmo já usado por trigger_blog_post() e por todo o
-- resto do sistema), eliminando o Vault secret 'radar_cron_secret' que
-- nunca deveria ter existido como uma chave separada.

CREATE OR REPLACE FUNCTION public.trigger_radar_scans()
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
    RAISE WARNING '[trigger_radar_scans] Vault sem storage_supabase_url — abortando';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;

  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_radar_scans] Vault sem cron_secret — abortando';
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

-- O Vault secret 'radar_cron_secret' fica órfão (nada mais o referencia) —
-- removido para não sobrar um segredo morto e confuso no Vault.
DELETE FROM vault.secrets WHERE name = 'radar_cron_secret';
