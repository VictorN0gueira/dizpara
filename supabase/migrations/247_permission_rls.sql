-- Migration 247: Enforcement de permissões granulares no banco
--
-- PROBLEMA (CRÍTICO):
--   A política leads_member_access (migration 152) é FOR ALL, o que inclui DELETE.
--   Um membro com can_delete_leads=false podia deletar leads diretamente via
--   Supabase SDK, bypassando a proteção frontend.
--
-- SOLUÇÃO:
--   Substituir a política FOR ALL por duas políticas separadas:
--     1. leads_member_read_write — SELECT, INSERT, UPDATE para todos os membros
--     2. leads_member_delete     — DELETE apenas para quem tem can_delete_leads=true
--
-- DECISÃO SOBRE can_export_leads:
--   SELECT não é restringido por can_export_leads porque membros precisam de SELECT
--   para fazer seu trabalho (visualizar leads). can_export_leads é uma proteção de UX
--   (impede o botão de exportar CSV), não de visibilidade de dados — isso é design
--   intencional e aceitável dado que membros têm acesso legítimo aos dados da org.

-- Remove política ALL existente
DROP POLICY IF EXISTS leads_member_access ON public.leads;

-- Membros: SELECT, INSERT, UPDATE em qualquer lead da org
CREATE POLICY leads_member_read_write ON public.leads
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
  );

-- Anula DELETE da política acima para membros sem can_delete_leads
-- Postgres avalia políticas permissivas com OR, mas policies de comando específico
-- têm precedência sobre FOR ALL quando criadas separadamente.
-- Usamos uma restrictive policy para DELETE de membros sem permissão:
DROP POLICY IF EXISTS leads_member_delete ON public.leads;

CREATE POLICY leads_member_delete ON public.leads
  AS RESTRICTIVE
  FOR DELETE TO authenticated
  USING (
    -- Permite apenas se: admin/owner OU member com can_delete_leads=true
    public.my_org_role() IN ('owner', 'admin')
    OR (
      public.my_org_role() = 'member'
      AND (
        SELECT (p.permissions->>'can_delete_leads')::boolean
        FROM public.profiles p
        WHERE p.id = auth.uid()
        LIMIT 1
      ) = true
    )
  );
