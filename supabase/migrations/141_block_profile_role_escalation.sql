-- Migration 141: Bloquear escalada de papel via REST API direta
--
-- VULNERABILIDADE CRÍTICA encontrada em auditoria 2026-06-07:
--   A política profile_update_own (migration 054) permite UPDATE no próprio perfil
--   mas NÃO restringe quais colunas podem ser alteradas. Qualquer membro autenticado
--   conseguia fazer:
--     PATCH /rest/v1/profiles?id=eq.<seu_uuid>  { "role": "admin" }
--   e escalar o próprio papel para admin ou owner, ganhando acesso total ao sistema.
--
-- Fix aplicado:
--   1. Column-level REVOKE: revoga UPDATE em colunas sensíveis de `authenticated`.
--      SECURITY DEFINER RPCs (update_member_role, etc.) rodam como dono da função
--      (postgres/supabase_admin) e não são afetadas por este REVOKE.
--   2. Trigger de defesa dupla: impede alterações de role/org_id mesmo por vias
--      alternativas (futuros grants acidentais, policies mal configuradas, etc.).
--
-- Colunas protegidas:
--   - role: só admin-actions (service_role) ou update_member_role RPC (SECURITY DEFINER)
--   - org_id: usuário nunca deve trocar de organização diretamente

-- ─────────────────────────────────────────────
-- 1. Column-level REVOKE na tabela profiles
--    O papel 'authenticated' perde a capacidade de atualizar as colunas
--    role e org_id diretamente via PostgREST/REST API.
--    Funções SECURITY DEFINER (owner = postgres) e service_role não são afetadas.
-- ─────────────────────────────────────────────
REVOKE UPDATE (role)   ON TABLE public.profiles FROM authenticated;
REVOKE UPDATE (org_id) ON TABLE public.profiles FROM authenticated;

-- ─────────────────────────────────────────────
-- 2. Trigger de defesa dupla: bloqueia alterações de role/org_id
--    para sessões authenticated mesmo que um grant acidental seja concedido.
--    service_role (Edge Functions admin, triggers de sistema) passa livre.
--    SECURITY DEFINER RPCs rodam como supabase_admin — também passam.
-- ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.prevent_profile_sensitive_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role e postgres (SECURITY DEFINER functions) passam sem restrição
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Bloqueia alterações de role via sessão authenticated
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Alteração de papel (role) não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de org_id (mudança de organização)
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração de organização não permitida diretamente.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_profile_sensitive_update ON public.profiles;
CREATE TRIGGER trg_prevent_profile_sensitive_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_sensitive_update();

-- ─────────────────────────────────────────────
-- 3. Comentário de segurança
-- ─────────────────────────────────────────────

-- VETORES BLOQUEADOS:
--
-- A. Escalada de papel via PATCH REST API:
--    PATCH /rest/v1/profiles?id=eq.X {"role":"admin"}
--    → Bloqueado por REVOKE UPDATE (role) + trigger (dupla defesa)
--
-- B. Troca de organização via PATCH REST API:
--    PATCH /rest/v1/profiles?id=eq.X {"org_id":"outra-org"}
--    → Bloqueado por REVOKE UPDATE (org_id) + trigger + WITH CHECK da policy
--
-- FLUXOS LEGÍTIMOS NÃO AFETADOS:
--    - update_member_role() RPC: SECURITY DEFINER → roda como postgres → sem restrição
--    - admin-actions Edge Function: usa service_role → sem restrição
--    - handle_new_user trigger: roda como service_role → sem restrição
--    - Usuário editando próprio nome/avatar: não altera role/org_id → não afetado
