-- ─────────────────────────────────────────────────────────────────────────────
-- 161: Configuração de credenciais para o cleanup de storage
--
-- ALTER DATABASE SET não é permitido para roles sem superuser no Supabase.
-- Solução: tabela _system_config com RLS habilitado e sem policies =
-- acesso negado para todos os usuários autenticados (PostgREST/anon).
-- Apenas funções SECURITY DEFINER conseguem ler os valores.
--
-- Para rotacionar a service_role_key no futuro, execute diretamente no
-- SQL Editor do Supabase (sem precisar de nova migration):
--   UPDATE public._system_config
--      SET value = 'nova-key'
--    WHERE key = 'storage_service_role_key';
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Tabela de config interna ────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public._system_config (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public._system_config ENABLE ROW LEVEL SECURITY;
-- Sem policies = nenhum acesso via PostgREST/authenticated.
-- Apenas funções SECURITY DEFINER e service_role acessam diretamente.

-- Ultimate Code Review Fase 0.1 (CRÍTICO): esta migration já rodou em produção
-- com o valor real da service_role JWT (vazada, bypassa toda RLS) em texto
-- puro na segunda linha do INSERT abaixo — e como usa `ON CONFLICT DO UPDATE`,
-- toda reexecução completa das migrations (supabase db reset / staging novo)
-- REINJETA a chave vazada em _system_config, mesmo depois de rotacionada no
-- painel Supabase (a nova key nunca chegaria aqui, mas o UPSERT sobrescreveria
-- qualquer valor manual colocado depois via UPDATE direto). Corrigido para
-- semear vazio: a migration 190 (que roda depois) já prioriza o Vault
-- ('storage_service_role_key' em vault.decrypted_secrets) e só cai neste
-- _system_config como fallback — um ambiente novo funciona assim que o
-- operador popular o Vault (ver "AÇÃO MANUAL OBRIGATÓRIA" no fim da 190),
-- sem nunca precisar (nem poder) reintroduzir o segredo aqui no git.
INSERT INTO public._system_config (key, value) VALUES
  ('storage_supabase_url',      'https://ekexwfgkvimblauzuybn.supabase.co'),
  ('storage_service_role_key',  '')
ON CONFLICT (key) DO UPDATE
  SET value = EXCLUDED.value, updated_at = NOW();

-- ── Atualiza process_storage_deletion_queue para ler da tabela de config ───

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
  -- Lê credenciais da tabela de config interna (acessível apenas via SECURITY DEFINER)
  SELECT value INTO v_url FROM public._system_config WHERE key = 'storage_supabase_url';
  SELECT value INTO v_key FROM public._system_config WHERE key = 'storage_service_role_key';

  IF v_url IS NULL OR v_url = '' THEN
    RETURN jsonb_build_object('error', 'storage_supabase_url não configurado na tabela _system_config');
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

      -- DELETE na Supabase Storage REST API via pg_net (assíncrono)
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

  -- Limpa registros já processados com mais de 30 dias
  DELETE FROM public.pending_storage_deletes
   WHERE deleted_at < NOW() - INTERVAL '30 days';

  RETURN jsonb_build_object('processed', v_deleted, 'failed', v_failed, 'at', NOW());
END;
$$;
