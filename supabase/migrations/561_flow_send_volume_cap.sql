-- 561_flow_send_volume_cap.sql
--
-- Segunda rodada da auditoria 2026-10-02: o mesmo padrão já documentado no
-- CLAUDE.md ("uma correção de bug num motor não se propaga pro motor irmão
-- automaticamente") se repetiu de novo -- Fluxos PLUS (flow-processor)
-- replica quase byte-a-byte os nós de envio de WhatsApp/e-mail do
-- trigger-processor, mas nunca recebeu NENHUM teto de volume mensal (migration
-- 560 corrigiu só trigger-processor). Mesmo vetor de abuso: um fluxo com nó
-- de envio processando muitos leads de uma vez não tem freio nenhum além do
-- guard de aquecimento diário (que o flow-processor já respeita via
-- checkWhatsAppSendGuard, migration 559 cobre ambos os motores porque o
-- guard é compartilhado).
--
-- Mesmo padrão atômico já usado 2x nesta auditoria (migrations 558/560):
-- tabela contador dedicada + RPC SECURITY DEFINER via upsert. Resource
-- PRÓPRIO ('flow_send_volume_monthly'), separado de
-- 'automation_send_volume_monthly' -- Fluxos PLUS já é um recurso de plano
-- distinto de triggers (flow_automations vs triggers, mesmos números hoje
-- mas contados separadamente) -- mesma filosofia se aplica ao volume.
-- Mesmos números generosos de automation_send_volume_monthly (feature
-- estabelecida, teto de segurança, não de restrição de uso normal).
CREATE TABLE IF NOT EXISTS public.flow_send_volume_counter (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  month_start date NOT NULL,
  sent_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month_start)
);

ALTER TABLE public.flow_send_volume_counter ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.claim_flow_send_volume_slot(p_org_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_plan text;
  v_limit integer;
  v_month date := date_trunc('month', now())::date;
  v_new_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  v_limit := public.plan_resource_limit(coalesce(v_plan, ''), 'flow_send_volume_monthly');

  INSERT INTO public.flow_send_volume_counter (org_id, month_start, sent_count, updated_at)
  VALUES (p_org_id, v_month, 1, now())
  ON CONFLICT (org_id, month_start)
    DO UPDATE SET sent_count = public.flow_send_volume_counter.sent_count + 1, updated_at = now()
  RETURNING sent_count INTO v_new_count;

  IF v_new_count > v_limit THEN
    UPDATE public.flow_send_volume_counter
      SET sent_count = sent_count - 1, updated_at = now()
      WHERE org_id = p_org_id AND month_start = v_month;
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_flow_send_volume_slot(uuid) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.claim_flow_send_volume_slot(uuid) IS
  'Reivindica atomicamente 1 slot do teto mensal de envio de Fluxos PLUS '
  '(recurso flow_send_volume_monthly, migration 561) -- mesmo padrão de '
  'claim_automation_send_volume_slot (migration 560), resource separado '
  'porque Fluxos PLUS (flow_automations) já é um recurso de plano distinto '
  'de automação clássica (triggers). Chamado só pelo flow-processor '
  '(service role) antes de envio real de WhatsApp/e-mail por nó de ação.';

-- CASE INTEIRO colado da definição VIVA (pg_get_functiondef), confirmado
-- idêntico à migration 560 antes de reescrever.
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
  RETURNS integer
  LANGUAGE sql
  IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5  -- era 3; sem sub-limite de tipo, qualquer combinação até 5+
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    -- Recursos novos (Fase 2, Bloco 1, 2026-09-21) --------------------------
    WHEN p_resource = 'whatsapp_templates' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 10
        WHEN 'pro'      THEN 30
        WHEN 'business' THEN 100
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    WHEN p_resource = 'pipeline_followup_rules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    WHEN p_resource = 'pipeline_followup_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 30
        WHEN 'inicial'  THEN 100
        WHEN 'pro'      THEN 500
        WHEN 'business' THEN 2000
        ELSE 0
      END
    WHEN p_resource = 'automation_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    -- Recurso novo (migration 561): envios reais de Fluxos PLUS por mês, por
    -- org (WhatsApp + e-mail juntos, nós de ação de um fluxo). Mesmos
    -- números de automation_send_volume_monthly -- mesma categoria/
    -- filosofia (teto de segurança generoso, feature estabelecida).
    WHEN p_resource = 'flow_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    ELSE 0
  END;
$function$;

COMMENT ON FUNCTION public.plan_resource_limit(text, text) IS
  'Limites numéricos de recursos por plano (CASE único). Recursos vivos: '
  'email_configs, whatsapp_instances, flow_automations, triggers, '
  'radar_monitors, campaign_schedules, whatsapp_templates, '
  'official_automations, pipeline_followup_rules, '
  'pipeline_followup_volume_monthly, automation_send_volume_monthly, '
  'flow_send_volume_monthly (migration 561, teto de volume mensal de '
  'Fluxos PLUS, separado da automação clássica). ATENÇÃO ao reescrever '
  'esta função: colar o CASE inteiro da definição viva (pg_get_functiondef), '
  'nunca só da migration mais antiga que a criou -- histórico de incidentes '
  'reais de perda de lógica nesta MESMA função (migrations 230, 417, 455, '
  'e a divergência entre a 524 e a 535 achada ao escrever a 553).';
