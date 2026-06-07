-- Migration 139: RLS com isolamento de papel — member (vendedor) só vê leads atribuídos
--
-- Arquitetura:
--   Postgres usa permissive policies com OR semântico por padrão.
--   Criamos DUAS políticas em leads:
--     1. leads_admin_access  — owner/admin vê e altera QUALQUER lead da org
--     2. leads_member_access — member vê/altera apenas assigned_to=uid OU created_by=uid
--   Qualquer uma que satisfaça dá acesso — seguro porque role é lida do banco (SECURITY DEFINER).

-- ─────────────────────────────────────────────
-- 1. Função auxiliar: papel do caller na org
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.my_org_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid() LIMIT 1;
$$;

-- Não expor ao anon; authenticated usa via políticas RLS
REVOKE EXECUTE ON FUNCTION public.my_org_role() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.my_org_role() TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 2. Substituir política única de leads por duas (admin + member)
-- ─────────────────────────────────────────────

DROP POLICY IF EXISTS "leads_isolation"    ON public.leads;
DROP POLICY IF EXISTS "leads_admin_access" ON public.leads;
DROP POLICY IF EXISTS "leads_member_access" ON public.leads;

-- Admin (owner ou admin): acessa todos os leads da org
CREATE POLICY "leads_admin_access" ON public.leads
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Vendedor (member): acessa apenas leads onde é responsável ou criador
CREATE POLICY "leads_member_access" ON public.leads
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
    AND (
      assigned_to = auth.uid()
      OR created_by = auth.uid()
    )
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
  );

-- ─────────────────────────────────────────────
-- 3. Perfis: members da mesma org podem se ver (para avatares/dropdowns)
--    Mas NÃO podem ver perfis de outras orgs
-- ─────────────────────────────────────────────

-- A política existente (profiles_isolation) já usa my_org_id().
-- Nenhuma alteração necessária — todos os membros da mesma org veem uns aos outros.

-- ─────────────────────────────────────────────
-- 4. org_invites: apenas admin pode ver (política já criada na migration 136)
-- ─────────────────────────────────────────────

-- Nada a fazer aqui — a política "org_invites_admin_all" já foi criada.

-- ─────────────────────────────────────────────
-- 5. Lead groups: member que criou um grupo pode ver e usar
--    (comportamento mantido; grupos são org-scoped, member acessa via
--     leads que ele pode ver — sem alteração no RLS de groups)
-- ─────────────────────────────────────────────

-- ─────────────────────────────────────────────
-- 6. Comentário de segurança
-- ─────────────────────────────────────────────

-- VETOR BLOQUEADO: member não pode fazer SELECT de leads não-atribuídos
-- mesmo que tente via PostgREST diretamente (Supabase SDK, REST, etc.).
-- O RLS filtra antes de qualquer dado sair do banco.
--
-- VETOR BLOQUEADO: member não pode alterar o próprio 'role' via UPDATE em profiles:
-- a migration 054 já bloqueia UPDATE de role via política profiles_update_own.
--
-- VETOR RESTANTE (aceitável): member pode atualizar campos de leads que ele
-- tem acesso (assigned_to=uid OU created_by=uid). Isso é intencional — o
-- vendedor precisa editar os leads com que trabalha. O campo assigned_to
-- dos próprios leads pode ser alterado apenas pelo admin (via frontend +
-- guard de papel). Se necessário em versões futuras, um trigger pode ser
-- adicionado para bloquear mudanças de assigned_to por members.
