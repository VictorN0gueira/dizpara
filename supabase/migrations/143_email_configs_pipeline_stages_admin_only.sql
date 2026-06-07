-- Migration 143: Restringir email_configs e pipeline_stages a admin/owner
--
-- PROBLEMAS CORRIGIDOS:
--
-- 1. email_configs — política "email_config_isolation" permitia QUALQUER membro
--    da org ler e escrever, incluindo o campo smtp_password (senha SMTP em texto).
--    Um membro (vendedor) podia:
--      a) Listar contas de email da org (GET /email_configs) → vaza credenciais SMTP
--      b) Inserir/deletar contas de email diretamente via Supabase SDK/REST
--    Fix: substituir por política que exige role IN ('owner', 'admin')
--
-- 2. pipeline_stages — política FOR ALL permitia qualquer membro renomear/recolorir
--    colunas do Kanban (labels e cores), afetando a visualização de toda a equipe.
--    Fix: separar SELECT (todos da org) de escrita (apenas admin/owner)

-- ============================================================
-- 1. email_configs — admin/owner apenas
-- ============================================================

DROP POLICY IF EXISTS "email_config_isolation"  ON public.email_configs;
DROP POLICY IF EXISTS "email_config_admin_only" ON public.email_configs;

CREATE POLICY "email_config_admin_only" ON public.email_configs
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- ============================================================
-- 2. pipeline_stages — leitura para todos, escrita apenas admin
-- ============================================================

DROP POLICY IF EXISTS "org_pipeline_stages"          ON public.pipeline_stages;
DROP POLICY IF EXISTS "pipeline_stages_read_org"     ON public.pipeline_stages;
DROP POLICY IF EXISTS "pipeline_stages_write_admin"  ON public.pipeline_stages;
DROP POLICY IF EXISTS "pipeline_stages_update_admin" ON public.pipeline_stages;
DROP POLICY IF EXISTS "pipeline_stages_delete_admin" ON public.pipeline_stages;

-- Leitura: todos os membros da org (necessário para renderizar o Kanban)
CREATE POLICY "pipeline_stages_read_org" ON public.pipeline_stages
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- Inserção: apenas admin/owner
CREATE POLICY "pipeline_stages_write_admin" ON public.pipeline_stages
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Atualização: apenas admin/owner
CREATE POLICY "pipeline_stages_update_admin" ON public.pipeline_stages
  FOR UPDATE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Deleção: apenas admin/owner
CREATE POLICY "pipeline_stages_delete_admin" ON public.pipeline_stages
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );
