-- Ultimate Code Review — Fase 3: políticas FOR ALL sem checagem de papel.
--
-- As migrations 143-147 endureceram um lote de tabelas separando SELECT
-- (todos os membros) de INSERT/UPDATE/DELETE (owner/admin ou permissão
-- granular). Tudo criado de 191 em diante — e algumas tabelas mais antigas
-- (013, 006, 024, 156, 184, 202, 217, 232, 255) — voltaram ao molde
-- `FOR ALL USING (org_id = my_org_id())`, sem checagem nenhuma além de
-- isolamento de org. Esta migration adiciona políticas RESTRICTIVE (aditivas,
-- nunca substituem as PERMISSIVE existentes) fechando cada uma:
--
--   flow_automation_runs, flow_automation_versions -> RESTRICTIVE
--     can_access_automations (mesma flag já usada em flow_automations/
--     triggers na migration 366 — consistência com o mesmo modelo)
--   ai_agent_credentials -> RESTRICTIVE owner/admin em write (SELECT
--     continua aberto: LlmModelConfigPanel/KnowledgeBaseToolConfigPanel
--     precisam listar credenciais pra qualquer membro montar um fluxo;
--     só a criação/exclusão é owner/admin, espelhando save-ai-credential)
--   ai_agent_messages -> RESTRICTIVE em SELECT (admin vê tudo, member só
--     leads assigned_to/created_by, mesmo padrão de wa_messages_member_read
--     na 145) + bloqueia INSERT/UPDATE/DELETE de `authenticated` inteiramente
--     (única escrita legítima é flow-processor via service_role, que
--     bypassa RLS e não é afetado)
--   campaign_instance_configs, campaign_recipients (UPDATE) -> RESTRICTIVE
--     can_manage_campaigns (mesma flag da migration 366 pra campaigns)
--   lead_custom_field_definitions -> RESTRICTIVE owner/admin em write
--     (SELECT aberto: LeadFormModal precisa listar as definições pra
--     qualquer membro preencher os campos de um lead)
--   lead_groups -> RESTRICTIVE owner/admin só em DELETE (LeadGroups.tsx:526
--     já esconde o botão de excluir com `isAdmin ?  : undefined` — o backend
--     nunca acompanhou; INSERT/UPDATE continuam abertos, a UI não os restringe)
--   tags -> RESTRICTIVE owner/admin em UPDATE/DELETE direto na tabela
--     (rename_tag/delete_tag continuam abertos a qualquer membro — são
--     SECURITY DEFINER, não são afetados por RLS — isso só fecha o bypass
--     de escrever direto na tabela sem passar pelas RPCs, que são as únicas
--     que propagam a mudança pra leads.tags e smart_lists)
--   notifications (DELETE) -> RESTRICTIVE: notificação pessoal
--     (user_id = auth.uid()) qualquer um apaga a própria; notificação
--     broadcast (user_id IS NULL — quota, chip banido, plano expirando,
--     LGPD) só owner/admin

-- ============================================================
-- 1. flow_automation_runs, flow_automation_versions
-- ============================================================

DROP POLICY IF EXISTS "flow_automation_runs_permission_insert" ON public.flow_automation_runs;
DROP POLICY IF EXISTS "flow_automation_runs_permission_update" ON public.flow_automation_runs;
DROP POLICY IF EXISTS "flow_automation_runs_permission_delete" ON public.flow_automation_runs;

CREATE POLICY "flow_automation_runs_permission_insert" ON public.flow_automation_runs
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "flow_automation_runs_permission_update" ON public.flow_automation_runs
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_automations'))
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "flow_automation_runs_permission_delete" ON public.flow_automation_runs
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_access_automations'));

DROP POLICY IF EXISTS "flow_automation_versions_permission_insert" ON public.flow_automation_versions;
DROP POLICY IF EXISTS "flow_automation_versions_permission_update" ON public.flow_automation_versions;
DROP POLICY IF EXISTS "flow_automation_versions_permission_delete" ON public.flow_automation_versions;

CREATE POLICY "flow_automation_versions_permission_insert" ON public.flow_automation_versions
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "flow_automation_versions_permission_update" ON public.flow_automation_versions
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_automations'))
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "flow_automation_versions_permission_delete" ON public.flow_automation_versions
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_access_automations'));

-- ============================================================
-- 2. ai_agent_credentials — SELECT aberto, write owner/admin
-- ============================================================

DROP POLICY IF EXISTS "ai_agent_credentials_role_insert" ON public.ai_agent_credentials;
DROP POLICY IF EXISTS "ai_agent_credentials_role_update" ON public.ai_agent_credentials;
DROP POLICY IF EXISTS "ai_agent_credentials_role_delete" ON public.ai_agent_credentials;

CREATE POLICY "ai_agent_credentials_role_insert" ON public.ai_agent_credentials
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "ai_agent_credentials_role_update" ON public.ai_agent_credentials
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "ai_agent_credentials_role_delete" ON public.ai_agent_credentials
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'));

-- ============================================================
-- 3. ai_agent_messages — SELECT restrita por atribuição, write bloqueado
--    pra authenticated (única escrita legítima é service_role)
-- ============================================================

DROP POLICY IF EXISTS "ai_agent_messages_role_select" ON public.ai_agent_messages;
DROP POLICY IF EXISTS "ai_agent_messages_block_insert" ON public.ai_agent_messages;
DROP POLICY IF EXISTS "ai_agent_messages_block_update" ON public.ai_agent_messages;
DROP POLICY IF EXISTS "ai_agent_messages_block_delete" ON public.ai_agent_messages;

CREATE POLICY "ai_agent_messages_role_select" ON public.ai_agent_messages
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    public.my_org_role() IN ('owner', 'admin')
    OR lead_id IN (
      SELECT id FROM public.leads
      WHERE org_id = public.my_org_id()
        AND (assigned_to = auth.uid() OR created_by = auth.uid())
    )
  );

CREATE POLICY "ai_agent_messages_block_insert" ON public.ai_agent_messages
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY "ai_agent_messages_block_update" ON public.ai_agent_messages
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY "ai_agent_messages_block_delete" ON public.ai_agent_messages
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (false);

-- ============================================================
-- 4. campaign_instance_configs, campaign_recipients (UPDATE) —
--    can_manage_campaigns
-- ============================================================

DROP POLICY IF EXISTS "campaign_instance_configs_permission_insert" ON public.campaign_instance_configs;
DROP POLICY IF EXISTS "campaign_instance_configs_permission_update" ON public.campaign_instance_configs;
DROP POLICY IF EXISTS "campaign_instance_configs_permission_delete" ON public.campaign_instance_configs;

CREATE POLICY "campaign_instance_configs_permission_insert" ON public.campaign_instance_configs
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_manage_campaigns'));

CREATE POLICY "campaign_instance_configs_permission_update" ON public.campaign_instance_configs
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_manage_campaigns'))
  WITH CHECK (public.has_permission('can_manage_campaigns'));

CREATE POLICY "campaign_instance_configs_permission_delete" ON public.campaign_instance_configs
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_manage_campaigns'));

DROP POLICY IF EXISTS "campaign_recipients_permission_update" ON public.campaign_recipients;

CREATE POLICY "campaign_recipients_permission_update" ON public.campaign_recipients
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_manage_campaigns'))
  WITH CHECK (public.has_permission('can_manage_campaigns'));

-- ============================================================
-- 5. lead_custom_field_definitions — SELECT aberto, write owner/admin
-- ============================================================

DROP POLICY IF EXISTS "lead_custom_field_definitions_role_insert" ON public.lead_custom_field_definitions;
DROP POLICY IF EXISTS "lead_custom_field_definitions_role_update" ON public.lead_custom_field_definitions;
DROP POLICY IF EXISTS "lead_custom_field_definitions_role_delete" ON public.lead_custom_field_definitions;

CREATE POLICY "lead_custom_field_definitions_role_insert" ON public.lead_custom_field_definitions
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "lead_custom_field_definitions_role_update" ON public.lead_custom_field_definitions
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "lead_custom_field_definitions_role_delete" ON public.lead_custom_field_definitions
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'));

-- ============================================================
-- 6. lead_groups — só DELETE vira owner/admin (INSERT/UPDATE a UI já
--    libera pra todo membro, sem gate de isAdmin)
-- ============================================================

DROP POLICY IF EXISTS "lead_groups_role_delete" ON public.lead_groups;

CREATE POLICY "lead_groups_role_delete" ON public.lead_groups
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'));

-- ============================================================
-- 7. tags — UPDATE/DELETE diretos na tabela viram owner/admin (as RPCs
--    rename_tag/delete_tag são SECURITY DEFINER e continuam abertas a
--    todo membro, não são afetadas por RLS)
-- ============================================================

DROP POLICY IF EXISTS "tags_role_update" ON public.tags;
DROP POLICY IF EXISTS "tags_role_delete" ON public.tags;

CREATE POLICY "tags_role_update" ON public.tags
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "tags_role_delete" ON public.tags
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'));

-- ============================================================
-- 8. notifications (DELETE) — broadcast (user_id IS NULL) só owner/admin;
--    pessoal (user_id = auth.uid()) continua livre pro próprio dono
-- ============================================================

DROP POLICY IF EXISTS "notifications_broadcast_delete_admin" ON public.notifications;

CREATE POLICY "notifications_broadcast_delete_admin" ON public.notifications
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (
    user_id = auth.uid()
    OR (user_id IS NULL AND public.my_org_role() IN ('owner', 'admin'))
  );
