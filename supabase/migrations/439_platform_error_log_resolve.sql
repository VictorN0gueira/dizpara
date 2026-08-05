-- Achado real (2026-08-05): o painel "Erros (ao vivo)" (ErrorFeed.tsx) busca
-- sempre os N erros mais recentes por created_at, sem noção de "resolvido" —
-- um erro de teste único de 2 dias atrás (chave OpenAI de teste, já
-- corrigida, ver comentário no código de collect-leads) continuava no topo
-- do painel só porque nada mais tinha errado depois, parecendo um problema
-- ativo quando não era.
--
-- resolved_by referencia profiles (mesmo padrão de created_by/assigned_to
-- já usado no restante do schema, não auth.users diretamente).
ALTER TABLE public.platform_error_log
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS platform_error_log_unresolved_idx
  ON public.platform_error_log (created_at DESC) WHERE resolved_at IS NULL;

-- Só INSERT (via logError, SECURITY DEFINER, bypassa RLS) e SELECT existiam.
-- Superadmin precisa poder marcar um erro como resolvido direto do cliente.
CREATE POLICY "platform_admins_update_error_log" ON public.platform_error_log
  FOR UPDATE USING (is_platform_admin()) WITH CHECK (is_platform_admin());

-- Limpeza pontual: os 4 registros de "Embeddings error 401" de 2026-08-03
-- eram teste deliberado (chave OpenAI de teste pra validar o fail-safe da
-- Places cache intelligence) — confirmado resolvido, chave real em produção
-- desde então, zero recorrência. Marcados como resolvidos (não apagados,
-- preserva o histórico) em vez de excluídos.
UPDATE public.platform_error_log
SET resolved_at = now()
WHERE function_name = 'collect-leads'
  AND error_message LIKE 'Embeddings error 401:%'
  AND created_at < '2026-08-04'
  AND resolved_at IS NULL;
