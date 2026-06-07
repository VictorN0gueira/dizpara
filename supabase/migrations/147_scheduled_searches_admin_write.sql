-- Migration 147: Restringir criação/cancelamento/exclusão de buscas agendadas a admin/owner
--
-- PROBLEMA:
-- A política "isolamento_org_scheduled_searches" usa FOR ALL com apenas org_id.
-- Um membro pode criar buscas agendadas ilimitadas, consumindo quota de API da org
-- e acessando o histórico de buscas de toda a equipe.
--
-- FIX: SELECT para todos da org (membro pode acompanhar status de suas próprias
-- buscas), INSERT/UPDATE/DELETE apenas para admin/owner.
-- Nota: scheduled_searches.created_by já existe na tabela, mas sem isolamento por
-- created_by na policy — a correção de papel no WITH CHECK é suficiente.

DROP POLICY IF EXISTS "isolamento_org_scheduled_searches" ON public.scheduled_searches;
DROP POLICY IF EXISTS "scheduled_searches_read_org"       ON public.scheduled_searches;
DROP POLICY IF EXISTS "scheduled_searches_write_admin"    ON public.scheduled_searches;
DROP POLICY IF EXISTS "scheduled_searches_update_admin"   ON public.scheduled_searches;
DROP POLICY IF EXISTS "scheduled_searches_delete_admin"   ON public.scheduled_searches;

-- Leitura: todos da org (membros podem ver o status das buscas)
CREATE POLICY "scheduled_searches_read_org" ON public.scheduled_searches
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- Inserção: apenas admin/owner
CREATE POLICY "scheduled_searches_insert_admin" ON public.scheduled_searches
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Atualização (cancelamento): apenas admin/owner
CREATE POLICY "scheduled_searches_update_admin" ON public.scheduled_searches
  FOR UPDATE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Exclusão: apenas admin/owner
CREATE POLICY "scheduled_searches_delete_admin" ON public.scheduled_searches
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );
