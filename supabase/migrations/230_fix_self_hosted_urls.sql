-- ─────────────────────────────────────────────────────────────────────────────
-- 230: Migrar todas as referências cloud → self-hosted (supabase.vnone.com.br)
--
-- Problema: migrations 165 e 192 têm a URL do projeto cloud hardcoded no
-- corpo das funções PL/pgSQL. A migration 161 inseriu a URL antiga na tabela
-- _system_config. Vault secrets com URLs completas de Edge Functions ainda
-- podem apontar para o cloud se não foram atualizados.
--
-- Esta migration:
--   1. Reescreve trigger_radar_scans() para ler URL do vault
--   2. Cria trigger_blog_post() e reagenda o cron (era inline SQL hardcoded)
--   3. Atualiza _system_config.storage_supabase_url
--   4. Atualiza em lote todos os vault secrets que ainda referenciam o cloud
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. trigger_radar_scans() ─────────────────────────────────────────────────
-- Antes: v_url text := 'https://ekexwfgkvimblauzuybn.supabase.co' (hardcoded)
-- Agora: lê 'storage_supabase_url' do vault (mesmo padrão de todas as outras fns)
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
    FROM vault.decrypted_secrets WHERE name = 'radar_cron_secret' LIMIT 1;

  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_radar_scans] Vault sem radar_cron_secret — abortando';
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

-- ── 2. trigger_blog_post() + reagendar cron ──────────────────────────────────
-- Antes: cron.schedule com net.http_post inline e URL hardcoded (migration 165)
-- Agora: função intermediária lê URL do vault (mesmo padrão de trigger_radar_scans)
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

  -- Tenta ler o cron_secret do vault; se ausente usa o valor do env CRON_SECRET
  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;

  IF v_secret IS NULL THEN
    -- Fallback: valor fixo do env (não é service_role — é apenas um token de disparo)
    v_secret := 'dz-cron-7b3f9e2a4c8d1f6e5a9b3c2d4f7e8a1b';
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

-- Reagenda o cron apontando para a função em vez do SQL inline hardcoded
DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-generate-blog-post'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'dizpara-generate-blog-post',
  '0 11 * * 1',
  $cron_cmd$ SELECT public.trigger_blog_post(); $cron_cmd$
);

-- ── 3. Atualiza _system_config ────────────────────────────────────────────────
-- Garante que o fallback de process_storage_deletion_queue também use a URL nova
UPDATE public._system_config
  SET value = 'https://supabase.vnone.com.br'
  WHERE key = 'storage_supabase_url'
    AND value LIKE '%ekexwfgkvimblauzuybn%';

-- ── 4. Atualiza vault secrets em lote ────────────────────────────────────────
-- Qualquer vault secret que ainda contenha a URL cloud é atualizado para o
-- self-hosted. Cobre transactional_url, auto_resume_url, advance_sequence_url,
-- weekly_report_url, storage_supabase_url e quaisquer outros URL-like secrets.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT id, name, decrypted_secret
    FROM vault.decrypted_secrets
    WHERE decrypted_secret LIKE '%ekexwfgkvimblauzuybn.supabase.co%'
  LOOP
    PERFORM vault.update_secret(
      r.id,
      replace(
        r.decrypted_secret,
        'https://ekexwfgkvimblauzuybn.supabase.co',
        'https://supabase.vnone.com.br'
      )
    );
    RAISE NOTICE '[230] vault secret atualizado: %', r.name;
  END LOOP;
END;
$$;
