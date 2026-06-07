-- Migration 145: Restringir escrita a admin/owner em whatsapp_instances, whatsapp_messages e campaign_steps
--
-- PROBLEMAS CORRIGIDOS:
--
-- 1. whatsapp_instances — política "whatsapp_isolation" é FOR ALL com apenas org_id.
--    Membro pode deletar instâncias WhatsApp via REST API diretamente.
--    Fix: separar SELECT (todos) de INSERT/UPDATE/DELETE (admin/owner apenas).
--
-- 2. whatsapp_messages — política "isolamento_org_wa_messages" é FOR ALL com apenas org_id.
--    Membro pode ler mensagens de leads não atribuídos a ele e inserir mensagens falsas.
--    Fix:
--      - Admin: acesso total
--      - Member: SELECT apenas em mensagens de leads assigned_to ou created_by ele
--      - INSERT/UPDATE/DELETE por authenticated bloqueados (edge functions usam service_role)
--
-- 3. campaign_steps — política FOR ALL sem verificação de papel.
--    Membro pode deletar/alterar passos de sequências de campanhas em andamento.
--    Fix: separar SELECT/INSERT (todos da org) de UPDATE/DELETE (admin/owner apenas).

-- ============================================================
-- 1. whatsapp_instances — leitura para todos, escrita admin only
-- ============================================================

DROP POLICY IF EXISTS "whatsapp_isolation"               ON public.whatsapp_instances;
DROP POLICY IF EXISTS "whatsapp_instances_read_org"      ON public.whatsapp_instances;
DROP POLICY IF EXISTS "whatsapp_instances_write_admin"   ON public.whatsapp_instances;
DROP POLICY IF EXISTS "whatsapp_instances_update_admin"  ON public.whatsapp_instances;
DROP POLICY IF EXISTS "whatsapp_instances_delete_admin"  ON public.whatsapp_instances;

-- Leitura: todos da org (edge functions de campanha precisam acessar instâncias)
CREATE POLICY "whatsapp_instances_read_org" ON public.whatsapp_instances
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- Inserção: apenas admin/owner
CREATE POLICY "whatsapp_instances_insert_admin" ON public.whatsapp_instances
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Atualização: apenas admin/owner
CREATE POLICY "whatsapp_instances_update_admin" ON public.whatsapp_instances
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
CREATE POLICY "whatsapp_instances_delete_admin" ON public.whatsapp_instances
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- ============================================================
-- 2. whatsapp_messages — admin vê tudo, member vê só seus leads
-- ============================================================

DROP POLICY IF EXISTS "isolamento_org_wa_messages"  ON public.whatsapp_messages;
DROP POLICY IF EXISTS "wa_messages_admin_all"        ON public.whatsapp_messages;
DROP POLICY IF EXISTS "wa_messages_member_read"      ON public.whatsapp_messages;

-- Admin/owner: acesso total (INSERT/UPDATE/DELETE usados por edge functions via service_role,
-- que bypassa RLS; estas políticas cobrem acesso autenticado direto)
CREATE POLICY "wa_messages_admin_all" ON public.whatsapp_messages
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Member: somente leitura, apenas mensagens de leads atribuídos ou criados por ele
CREATE POLICY "wa_messages_member_read" ON public.whatsapp_messages
  FOR SELECT TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
    AND (
      lead_id IS NOT NULL
      AND lead_id IN (
        SELECT id FROM public.leads
        WHERE org_id = public.my_org_id()
          AND (assigned_to = auth.uid() OR created_by = auth.uid())
      )
    )
  );

-- ============================================================
-- 3. campaign_steps — leitura/criação para todos, escrita destrutiva admin only
-- ============================================================

DROP POLICY IF EXISTS "org members can manage their campaign steps" ON public.campaign_steps;
DROP POLICY IF EXISTS "campaign_steps_read_org"                     ON public.campaign_steps;
DROP POLICY IF EXISTS "campaign_steps_insert_org"                   ON public.campaign_steps;
DROP POLICY IF EXISTS "campaign_steps_update_admin"                 ON public.campaign_steps;
DROP POLICY IF EXISTS "campaign_steps_delete_admin"                 ON public.campaign_steps;

-- Leitura: todos da org (membros precisam ver os passos para exibição de campanhas)
CREATE POLICY "campaign_steps_read_org" ON public.campaign_steps
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- Inserção: todos da org (criação de campanha-sequência gera steps)
CREATE POLICY "campaign_steps_insert_org" ON public.campaign_steps
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.my_org_id());

-- Atualização: apenas admin/owner
CREATE POLICY "campaign_steps_update_admin" ON public.campaign_steps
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
CREATE POLICY "campaign_steps_delete_admin" ON public.campaign_steps
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );
