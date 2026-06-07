-- Migration 146: Corrigir política de smart_lists — adicionar WITH CHECK e restringir DELETE a admin
--
-- PROBLEMA:
-- A política "smart_lists_org" usa apenas USING sem WITH CHECK.
-- Sem WITH CHECK em UPDATE, o PostgreSQL usa o USING como fallback,
-- mas a ausência explícita é uma má prática e pode permitir edge cases
-- onde org_id seja trocado via UPDATE (cross-tenant poisoning potencial).
--
-- Adicionalmente, qualquer membro pode deletar smart lists criadas por outros
-- membros da org, incluindo listas usadas em campanhas configuradas pelo admin.
--
-- FIX: recriar a política com WITH CHECK explícito e separar DELETE para admin/owner.

DROP POLICY IF EXISTS "smart_lists_org"          ON public.smart_lists;
DROP POLICY IF EXISTS "smart_lists_read_org"     ON public.smart_lists;
DROP POLICY IF EXISTS "smart_lists_write_org"    ON public.smart_lists;
DROP POLICY IF EXISTS "smart_lists_delete_admin" ON public.smart_lists;

-- Leitura: todos os membros da org
CREATE POLICY "smart_lists_read_org" ON public.smart_lists
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- Inserção e atualização: todos da org com WITH CHECK explícito (bloqueia cross-tenant)
CREATE POLICY "smart_lists_write_org" ON public.smart_lists
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.my_org_id());

CREATE POLICY "smart_lists_update_org" ON public.smart_lists
  FOR UPDATE TO authenticated
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

-- Exclusão: apenas admin/owner (listas podem ser usadas em campanhas de toda a equipe)
CREATE POLICY "smart_lists_delete_admin" ON public.smart_lists
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );
