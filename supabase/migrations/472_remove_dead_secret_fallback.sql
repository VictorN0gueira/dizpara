-- Migration 472 — Remove o fallback de segredo hardcoded de
-- trigger_blog_post(), achado da revisão de segurança de 2026-09-04.
--
-- migrations/165 e 230 escreveram um fallback: se o Vault não tivesse
-- 'cron_secret', a função usava o literal
-- 'dz-cron-7b3f9e2a4c8d1f6e5a9b3c2d4f7e8a1b' hardcoded. Confirmado que esse
-- valor NÃO bate com o CRON_SECRET real de produção (hash SHA-256
-- diferente) — não é uma exposição ativa hoje, e 'cron_secret' está
-- corretamente presente no Vault, então esse fallback é código morto na
-- prática. Mas é uma violação direta da regra do próprio CLAUDE.md ("nunca
-- colar segredo real... em código versionado" — mesmo não sendo o valor
-- REAL, o padrão de commitar um "segredo de emergência" é o problema) e um
-- risco silencioso: se o Vault um dia perder 'cron_secret' (rotação
-- incompleta, erro operacional), a função autenticaria com um valor MORTO
-- em vez de falhar visivelmente — ninguém saberia que o post de blog
-- semanal parou até notar a ausência, exatamente como aconteceu com o
-- 'radar_cron_secret' corrigido na migration 468.
--
-- Fix: mesmo padrão já usado em trigger_radar_scans() — RAISE WARNING +
-- RETURN se o secret não existir, em vez de inventar um valor. Não
-- reescrevemos o histórico do git (165/230 continuam com o literal morto
-- no histórico) — só corrige o comportamento ao vivo daqui pra frente.

CREATE OR REPLACE FUNCTION public.trigger_blog_post()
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
    RAISE WARNING '[trigger_blog_post] Vault sem storage_supabase_url — abortando';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;

  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_blog_post] Vault sem cron_secret — abortando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/generate-blog-post',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body    := '{"auto": true}'::jsonb
  );
END;
$$;
