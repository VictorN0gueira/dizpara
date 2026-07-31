-- Ultimate Code Review — Fase 2.16 (achado): permissões granulares cosméticas.
--
-- OrgContext.hasPermission() (src/contexts/OrgContext.tsx:480-494) já implementa a
-- regra real: owner sempre true; se o profile tem um valor explícito em
-- `permissions->>key`, esse valor vence; senão admin é true; senão member só é
-- true por padrão para 6 das 11 chaves (can_manage_campaigns, can_manage_forms,
-- can_access_radar, can_access_pipeline, can_access_calendar,
-- can_access_smart_lists). Isso só gateia ROTAS no frontend — nenhuma dessas
-- 10 chaves (fora can_delete_leads, resolvida na 247) tinha qualquer
-- verificação equivalente no backend: um admin com `can_access_connections:
-- false` explícito continuava conseguindo chamar connect-whatsapp/test-smtp
-- direto, e um member com `can_manage_campaigns: false` continuava
-- conseguindo criar/editar campanhas via REST direto.
--
-- Esta migration cria `public.has_permission(key)`, réplica exata da função
-- do frontend, e aplica políticas RESTRICTIVE nas tabelas onde a permissão
-- gateia uma escrita real:
--   can_manage_campaigns    -> campaigns (insert/update/delete)
--   can_manage_forms        -> capture_forms (insert/update/delete)
--   can_access_smart_lists  -> smart_lists (insert/update — delete já é
--                              admin/owner só, migration 146)
--   can_access_radar        -> radar_monitors (insert/update/delete)
--   can_access_automations  -> triggers, flow_automations (insert/update/delete)
--   can_access_connections  -> whatsapp_instances (insert/update/delete),
--                              email_configs (all — já é admin/owner só,
--                              migration 143, aqui soma a checagem de permissão)
--
-- can_access_billing é reforçada nas Edge Functions (create-checkout-session,
-- cancel-subscription), que já checam role mas não a flag explícita.
--
-- can_access_pipeline e can_access_calendar não têm recurso de escrita
-- próprio: Pipeline lê/edita `leads` (já liberado a todo membro da org,
-- independente desta flag) e `pipeline_stages` (já admin/owner só desde a
-- 143); Calendar é somente leitura de `campaigns`/`campaign_steps` (já
-- cobertos por RLS de org). Não há o que reforçar no backend além do que já
-- existe — são gates puramente de visibilidade de página no frontend.

CREATE OR REPLACE FUNCTION public.has_permission(p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT
        CASE
          WHEN p.role = 'owner' THEN true
          WHEN (p.permissions ->> p_key) IS NOT NULL THEN (p.permissions ->> p_key)::boolean
          WHEN p.role = 'admin' THEN true
          ELSE p_key IN (
            'can_manage_campaigns', 'can_manage_forms', 'can_access_radar',
            'can_access_pipeline', 'can_access_calendar', 'can_access_smart_lists'
          )
        END
      FROM public.profiles p
      WHERE p.id = auth.uid()
    ),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.has_permission(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(text) TO authenticated, service_role;

-- ============================================================
-- 1. campaigns — can_manage_campaigns
-- ============================================================

DROP POLICY IF EXISTS "campaigns_permission_insert" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_permission_update" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_permission_delete" ON public.campaigns;

CREATE POLICY "campaigns_permission_insert" ON public.campaigns
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_manage_campaigns'));

CREATE POLICY "campaigns_permission_update" ON public.campaigns
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_manage_campaigns'))
  WITH CHECK (public.has_permission('can_manage_campaigns'));

CREATE POLICY "campaigns_permission_delete" ON public.campaigns
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_manage_campaigns'));

-- ============================================================
-- 2. capture_forms — can_manage_forms
-- ============================================================

DROP POLICY IF EXISTS "capture_forms_permission_insert" ON public.capture_forms;
DROP POLICY IF EXISTS "capture_forms_permission_update" ON public.capture_forms;
DROP POLICY IF EXISTS "capture_forms_permission_delete" ON public.capture_forms;

CREATE POLICY "capture_forms_permission_insert" ON public.capture_forms
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_manage_forms'));

CREATE POLICY "capture_forms_permission_update" ON public.capture_forms
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_manage_forms'))
  WITH CHECK (public.has_permission('can_manage_forms'));

CREATE POLICY "capture_forms_permission_delete" ON public.capture_forms
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_manage_forms'));

-- ============================================================
-- 3. smart_lists — can_access_smart_lists (delete já é admin/owner, 146)
-- ============================================================

DROP POLICY IF EXISTS "smart_lists_permission_insert" ON public.smart_lists;
DROP POLICY IF EXISTS "smart_lists_permission_update" ON public.smart_lists;

CREATE POLICY "smart_lists_permission_insert" ON public.smart_lists
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_smart_lists'));

CREATE POLICY "smart_lists_permission_update" ON public.smart_lists
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_smart_lists'))
  WITH CHECK (public.has_permission('can_access_smart_lists'));

-- ============================================================
-- 4. radar_monitors — can_access_radar (hoje sem checagem de papel nenhuma)
-- ============================================================

DROP POLICY IF EXISTS "radar_monitors_permission_insert" ON public.radar_monitors;
DROP POLICY IF EXISTS "radar_monitors_permission_update" ON public.radar_monitors;
DROP POLICY IF EXISTS "radar_monitors_permission_delete" ON public.radar_monitors;

CREATE POLICY "radar_monitors_permission_insert" ON public.radar_monitors
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_radar'));

CREATE POLICY "radar_monitors_permission_update" ON public.radar_monitors
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_radar'))
  WITH CHECK (public.has_permission('can_access_radar'));

CREATE POLICY "radar_monitors_permission_delete" ON public.radar_monitors
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_access_radar'));

-- ============================================================
-- 5. triggers, flow_automations — can_access_automations (hoje sem
--    checagem de papel nenhuma, qualquer membro da org tem CRUD total)
-- ============================================================

DROP POLICY IF EXISTS "triggers_permission_insert" ON public.triggers;
DROP POLICY IF EXISTS "triggers_permission_update" ON public.triggers;
DROP POLICY IF EXISTS "triggers_permission_delete" ON public.triggers;

CREATE POLICY "triggers_permission_insert" ON public.triggers
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "triggers_permission_update" ON public.triggers
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_automations'))
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "triggers_permission_delete" ON public.triggers
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_access_automations'));

DROP POLICY IF EXISTS "flow_automations_permission_insert" ON public.flow_automations;
DROP POLICY IF EXISTS "flow_automations_permission_update" ON public.flow_automations;
DROP POLICY IF EXISTS "flow_automations_permission_delete" ON public.flow_automations;

CREATE POLICY "flow_automations_permission_insert" ON public.flow_automations
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "flow_automations_permission_update" ON public.flow_automations
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_automations'))
  WITH CHECK (public.has_permission('can_access_automations'));

CREATE POLICY "flow_automations_permission_delete" ON public.flow_automations
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_access_automations'));

-- ============================================================
-- 6. whatsapp_instances, email_configs — can_access_connections
--    (escrita já é admin/owner só via role — 145/143; aqui soma a checagem
--    da flag explícita, que hoje não bloqueia um admin com a flag negada)
-- ============================================================

DROP POLICY IF EXISTS "whatsapp_instances_permission_insert" ON public.whatsapp_instances;
DROP POLICY IF EXISTS "whatsapp_instances_permission_update" ON public.whatsapp_instances;
DROP POLICY IF EXISTS "whatsapp_instances_permission_delete" ON public.whatsapp_instances;

CREATE POLICY "whatsapp_instances_permission_insert" ON public.whatsapp_instances
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('can_access_connections'));

CREATE POLICY "whatsapp_instances_permission_update" ON public.whatsapp_instances
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.has_permission('can_access_connections'))
  WITH CHECK (public.has_permission('can_access_connections'));

CREATE POLICY "whatsapp_instances_permission_delete" ON public.whatsapp_instances
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.has_permission('can_access_connections'));

DROP POLICY IF EXISTS "email_configs_permission" ON public.email_configs;

CREATE POLICY "email_configs_permission" ON public.email_configs
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_permission('can_access_connections'))
  WITH CHECK (public.has_permission('can_access_connections'));
