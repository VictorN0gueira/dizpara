-- ─────────────────────────────────────────────────────────────────────────────
-- 190: Remover a service_role key hardcoded das funções do banco
--
-- PROBLEMA (CRÍTICO): a service_role JWT (que BYPASSA toda a RLS) estava embutida
-- em texto puro e versionada no git em três pontos:
--   • 060/061 fire_lead_status_changed — Bearer no header do net.http_post
--   • 161 _system_config — valor 'storage_service_role_key'
-- Qualquer pessoa com acesso ao repositório obtinha uma chave válida (exp 2036)
-- capaz de ler/escrever qualquer linha de qualquer organização.
--
-- ESTA MIGRATION remove a key do CÓDIGO. Porém, como a key vazada permanece no
-- HISTÓRICO do git, ela DEVE ser ROTACIONADA no painel Supabase (ação manual —
-- ver bloco "AÇÃO MANUAL OBRIGATÓRIA" ao final). Sem rotação, a key continua
-- válida mesmo após esta migration.
--
-- ESTRATÉGIA:
--   1. fire_lead_status_changed: o trigger-processor tem verify_jwt=false e valida
--      apenas o X-Internal-Token (INTERNAL_FUNCTION_TOKEN). O Bearer service_role
--      era desnecessário. Trocamos por X-Internal-Token lido do Vault
--      ('internal_function_token', já criado na migration 032). Elimina a key aqui.
--   2. process_storage_deletion_queue: a Storage REST API exige service_role. Lê
--      a key PRIMEIRO do Vault ('storage_service_role_key'); só usa _system_config
--      como fallback de transição. Após o usuário guardar a NOVA key no Vault, o
--      valor antigo de _system_config pode ser apagado com segurança.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. fire_lead_status_changed: X-Internal-Token do Vault (sem service_role) ──
CREATE OR REPLACE FUNCTION public.fire_lead_status_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  -- Só processa quando o status realmente mudou
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  -- Loop protection: update do trigger-processor usa service_role.
  -- Frontend usa authenticated. Só dispara para mudanças do frontend.
  IF current_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Credenciais do Vault (sem segredo hardcoded). 'internal_function_token' é o
  -- mesmo secret usado pelos crons (migration 032) e validado pelo trigger-processor.
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    -- fallback: monta a URL base do projeto a partir do app setting, se existir
    v_url := current_setting('app.supabase_url', true);
  END IF;

  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  -- Sem token configurado: não dispara (fail-safe; evita chamada não autenticada).
  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    headers := jsonb_build_object(
      'Content-Type',    'application/json',
      'X-Internal-Token', v_token
    ),
    body    := jsonb_build_object(
      'event',      'lead_status_changed',
      'lead_id',    NEW.id::text,
      'org_id',     NEW.org_id::text,
      'old_status', OLD.status,
      'new_status', NEW.status
    )::text
  );

  RETURN NEW;
END;
$$;

-- ── 2. process_storage_deletion_queue: prefere Vault, fallback _system_config ──
CREATE OR REPLACE FUNCTION public.process_storage_deletion_queue()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url     TEXT;
  v_key     TEXT;
  v_rec     RECORD;
  v_deleted INT := 0;
  v_failed  INT := 0;
BEGIN
  -- URL: Vault → _system_config (fallback)
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL OR v_url = '' THEN
    SELECT value INTO v_url FROM public._system_config WHERE key = 'storage_supabase_url';
  END IF;

  -- service_role key: Vault (preferido — guardar a NOVA key aqui) → _system_config (fallback)
  SELECT decrypted_secret INTO v_key
    FROM vault.decrypted_secrets WHERE name = 'storage_service_role_key' LIMIT 1;
  IF v_key IS NULL OR v_key = '' THEN
    SELECT value INTO v_key FROM public._system_config WHERE key = 'storage_service_role_key';
  END IF;

  IF v_url IS NULL OR v_url = '' OR v_key IS NULL OR v_key = '' THEN
    RETURN jsonb_build_object('error', 'storage credentials ausentes (Vault e _system_config)');
  END IF;

  FOR v_rec IN
    SELECT id, bucket, file_path
    FROM public.pending_storage_deletes
    WHERE deleted_at IS NULL AND attempts < 5
    ORDER BY queued_at
    LIMIT 100
  LOOP
    BEGIN
      UPDATE public.pending_storage_deletes
         SET attempts = attempts + 1
       WHERE id = v_rec.id;

      PERFORM net.http_delete(
        url     := v_url || '/storage/v1/object/' || v_rec.bucket || '/' || v_rec.file_path,
        headers := jsonb_build_object('Authorization', 'Bearer ' || v_key)
      );

      UPDATE public.pending_storage_deletes
         SET deleted_at = NOW(), last_error = NULL
       WHERE id = v_rec.id;

      v_deleted := v_deleted + 1;

    EXCEPTION WHEN OTHERS THEN
      UPDATE public.pending_storage_deletes
         SET last_error = SQLERRM
       WHERE id = v_rec.id;
      v_failed := v_failed + 1;
    END;
  END LOOP;

  DELETE FROM public.pending_storage_deletes
   WHERE deleted_at < NOW() - INTERVAL '30 days';

  RETURN jsonb_build_object('processed', v_deleted, 'failed', v_failed, 'at', NOW());
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- AÇÃO MANUAL OBRIGATÓRIA (executar no painel Supabase, FORA do git):
--
-- 1. ROTACIONAR a service_role key:
--      Settings → API → "Rotate" na service_role key.
--    (a key antiga, vazada no git, fica inválida — este é o passo que de fato
--     fecha a brecha; tudo o mais é defesa em profundidade)
--
-- 2. Atualizar a nova key onde ela é consumida fora do git:
--    a) Build args / env do deploy (Easypanel) e env das Edge Functions
--       (SUPABASE_SERVICE_ROLE_KEY).
--    b) Guardar a nova key no Vault para o storage cleanup:
--         select vault.create_secret('<NOVA_SERVICE_ROLE_KEY>', 'storage_service_role_key');
--         select vault.create_secret('https://ekexwfgkvimblauzuybn.supabase.co', 'storage_supabase_url'); -- se ainda não existir
--
-- 3. Após confirmar que o Vault tem a nova key, apagar o valor antigo do schema:
--         update public._system_config
--            set value = '' where key = 'storage_service_role_key';
--    (a função acima já prioriza o Vault; o _system_config vira só fallback vazio)
--
-- 4. (Recomendado) Limpar a key do HISTÓRICO do git com git filter-repo / BFG,
--    já que apagar do código atual não remove dos commits passados.
-- ─────────────────────────────────────────────────────────────────────────────
