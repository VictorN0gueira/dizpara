-- Migration 624: escopo `campaigns:write` (criar/editar campanha via API pública)
-- e suporte de banco pro endpoint `POST /v1/campaigns` (Tasks 1 e 2 do plano de
-- completude da API/MCP).
--
-- Task 1 (este bloco): adiciona o escopo `campaigns:write`, distinto de
-- `campaigns:send` (disparo/pausa/retomada/reinício). Reescreve
-- `api_token_allowed_scopes()` e `api_profile_can_scope()` COLANDO o corpo
-- VIVO da migration 571 inteiro (armadilha do CLAUDE.md: CREATE OR REPLACE
-- perde lógica quando a reescrita parte de uma versão antiga/parcial). Quem
-- gerencia campanha (`can_manage_campaigns`) cria, lê e dispara -- mesma
-- permissão de `campaigns:read`/`campaigns:send`.

CREATE OR REPLACE FUNCTION public.api_token_allowed_scopes()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'leads:read', 'leads:write', 'leads:delete', 'leads:capture',
    'campaigns:read', 'campaigns:write', 'campaigns:send',
    'forms:read', 'forms:write', 'forms:submit',
    'pipeline:read', 'pipeline:write',
    'groups:read', 'groups:write',
    'smartlists:read',
    'tags:read', 'tags:write',
    'whatsapp:read',
    'templates:read',
    'org:read',
    'webhooks:manage'
  ]::text[];
$$;

CREATE OR REPLACE FUNCTION public.api_profile_can_scope(p_role text, p_permissions jsonb, p_scope text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_scope
    WHEN 'leads:read'        THEN true
    WHEN 'leads:write'       THEN true
    WHEN 'leads:delete'      THEN public.api_profile_has_permission(p_role, p_permissions, 'can_delete_leads')
    WHEN 'leads:capture'     THEN true
    WHEN 'campaigns:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'campaigns:write'   THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'campaigns:send'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'forms:read'        THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:write'       THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:submit'      THEN true
    WHEN 'pipeline:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'pipeline:write'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'groups:read'       THEN true
    WHEN 'groups:write'      THEN true
    WHEN 'smartlists:read'   THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')
    WHEN 'tags:read'         THEN true
    WHEN 'tags:write'        THEN p_role IN ('owner', 'admin')
    WHEN 'whatsapp:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')
    WHEN 'templates:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'org:read'          THEN true
    WHEN 'webhooks:manage'   THEN p_role IN ('owner', 'admin')
    ELSE false
  END;
$$;

-- CREATE OR REPLACE preserva o ACL (mesma assinatura das duas funções, sem
-- parâmetro novo): continuam service_role-only, como na 571/565. Reafirmado
-- explicitamente pra não depender disso (CLAUDE.md).
REVOKE ALL ON FUNCTION public.api_token_allowed_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_token_allowed_scopes() TO service_role;
REVOKE ALL ON FUNCTION public.api_profile_can_scope(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_profile_can_scope(text, jsonb, text) TO service_role;

-- Task 2 (mesma migration): RPC `api_create_campaign`, consumida pelo
-- endpoint `POST /v1/campaigns` (Task 6, ainda não implementada) pra criar
-- campanha como rascunho ou agendada, inserindo atomicamente em
-- `campaigns` e `campaign_recipients`. SECURITY DEFINER porque o chamador
-- roda como `service_role` sem contexto de org (igual às outras RPCs
-- `api_*` já existentes nas migrations 565-581). Todo campo opcional é lido
-- de `p_campaign` com COALESCE pro MESMO default da coluna (nunca um
-- default novo decidido aqui) -- a decisão de negócio de qual default
-- aplicar já é feita no TS (Task 4) antes de montar `p_campaign`; o
-- COALESCE aqui é só rede de segurança caso a chave não venha.
CREATE OR REPLACE FUNCTION public.api_create_campaign(
  p_org_id uuid, p_actor_id uuid, p_campaign jsonb, p_lead_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_campaign_id uuid;
  v_status text;
BEGIN
  IF array_length(p_lead_ids, 1) IS NULL OR array_length(p_lead_ids, 1) = 0 THEN
    RAISE EXCEPTION 'A campanha precisa de ao menos um destinatário' USING ERRCODE = 'check_violation';
  END IF;

  -- status é sempre derivado (nunca aceito de p_campaign), igual à tela:
  -- com scheduled_at vira 'agendada', sem vira 'rascunho'.
  v_status := CASE WHEN p_campaign->>'scheduled_at' IS NOT NULL THEN 'agendada' ELSE 'rascunho' END;

  INSERT INTO public.campaigns (
    org_id, name, channel, campaign_type, subject, body_text, status,
    scheduled_at, whatsapp_instance_id, email_config_id, whatsapp_template_id,
    message_mode, template_bindings, total_recipients, daily_limit,
    send_speed, random_interval, send_optout_footer, work_hours_start,
    work_hours_end, end_at, created_by
  )
  SELECT
    p_org_id,
    p_campaign->>'name',
    p_campaign->>'channel',
    COALESCE(p_campaign->>'campaign_type', 'prospecting'),
    p_campaign->>'subject',
    p_campaign->>'body_text',
    v_status,
    (p_campaign->>'scheduled_at')::timestamptz,
    (p_campaign->>'whatsapp_instance_id')::uuid,
    (p_campaign->>'email_config_id')::uuid,
    (p_campaign->>'whatsapp_template_id')::uuid,
    p_campaign->>'message_mode',
    -- `->` preserva o jsonb 'null' literal (diferente de `->>`, que já devolve SQL NULL pra
    -- json null): o TS sempre manda `template_bindings: null` pra e-mail, texto livre e
    -- WhatsApp sem bindings (campaigns-create.ts), e o jsonb 'null' NÃO satisfaz o CHECK
    -- `template_bindings IS NULL OR jsonb_typeof(template_bindings) = 'object'` (migration 531)
    -- -- vira 23514 em TODA campanha nesses casos. Mesma armadilha e mesmo fix já usados nas
    -- migrations 451/542 (NULLIF(..., 'null'::jsonb) normaliza o jsonb 'null' pra SQL NULL de verdade).
    NULLIF(p_campaign->'template_bindings', 'null'::jsonb),
    array_length(p_lead_ids, 1),
    (p_campaign->>'daily_limit')::integer,
    COALESCE(p_campaign->>'send_speed', 'medio'),
    COALESCE((p_campaign->>'random_interval')::boolean, true),
    COALESCE((p_campaign->>'send_optout_footer')::boolean, true),
    p_campaign->>'work_hours_start',
    p_campaign->>'work_hours_end',
    (p_campaign->>'end_at')::timestamptz,
    p_actor_id
  RETURNING id INTO v_campaign_id;

  -- Mesmo shape mínimo que a tela usa pra inserir destinatário: org_id é
  -- preenchido por trg_set_campaign_recipient_org_id (BEFORE INSERT),
  -- nunca incluído aqui explicitamente.
  INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
  SELECT v_campaign_id, unnest(p_lead_ids), 'pendente';

  RETURN jsonb_build_object(
    'id', v_campaign_id,
    'status', v_status,
    'total_recipients', array_length(p_lead_ids, 1)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.api_create_campaign(uuid, uuid, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_create_campaign(uuid, uuid, jsonb, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
