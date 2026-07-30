-- FIX CRÍTICO — exclusão de conta está 100% quebrada em produção desde a
-- migration 114_revoke_secret_rpcs_from_clients.sql.
--
-- Achado durante a auditoria de veracidade/LGPD (Fase 6, 2026-07-30), ao
-- testar ponta a ponta o fix do bug do frontend (Settings.tsx não enviava
-- a senha exigida por delete-account/index.ts).
--
-- Causa raiz: a migration 114 revogou EXECUTE em
-- public.delete_operator_account(uuid) de `authenticated` e concedeu
-- SOMENTE a `service_role`, para impedir um atacante de chamar a RPC via
-- PostgREST com um user_id arbitrário. Só que a função (093/276) já se
-- protege disso internamente:
--
--   IF p_user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Não autorizado';
--
-- — ou seja, só o PRÓPRIO usuário logado (via JWT) já conseguia passar
-- dessa checagem, mesmo com EXECUTE liberado pra `authenticated`. A revoke
-- da 114 foi redundante com essa proteção E quebrou o único caminho viável
-- de chamada: `delete-account/index.ts:128` chama a RPC com `userClient`
-- (JWT do usuário, role `authenticated`) justamente porque com
-- `adminClient` (service_role) o `auth.uid()` retorna NULL e a própria RPC
-- rejeitaria com "Não autorizado" (comentário original em
-- delete-account/index.ts:124-127).
--
-- Resultado: authenticated → "permission denied for function
-- delete_operator_account" (bloqueado pela 114); service_role → "Não
-- autorizado" (bloqueado pela checagem interna). Nenhum caminho funciona.
-- Confirmado em produção com conta de teste descartável antes deste fix:
-- HTTP 400 "permission denied for function delete_operator_account".
--
-- Fix: restaura EXECUTE para `authenticated`. A checagem interna
-- (auth.uid() = p_user_id) já impede o abuso que a 114 tentava prevenir —
-- não há regressão de segurança em devolver a permissão.

GRANT EXECUTE ON FUNCTION public.delete_operator_account(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
