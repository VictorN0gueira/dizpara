-- 560_automation_send_volume_cap.sql
--
-- Achado HIGH da auditoria 2026-10-02 (agente de concorrência cross-cutting):
-- automações clássicas (triggers, action_type IN ('send_whatsapp','send_email'))
-- NUNCA tiveram nenhum teto de volume mensal -- o MESMO vetor de abuso do
-- follow-up (bulk-move de leads + ação de envio = rajada sem limite) já era
-- possível com uma automação clássica comum, configurada antes desta sessão.
-- O follow-up novo (migration 553/558) ficou, ironicamente, MAIS protegido
-- que o mecanismo legado equivalente.
--
-- Mesmo padrão já usado pro follow-up (migration 558, decisão já validada
-- nesta auditoria): tabela contador dedicada + RPC SECURITY DEFINER via
-- upsert atômico (INSERT ... ON CONFLICT DO UPDATE), evitando o
-- check-then-act (SELECT COUNT solto) que já causou incidente real neste
-- projeto (migration 493, "FOR SHARE não serializa").
--
-- Números deliberadamente GENEROSOS (decisão autônoma de limite de plano,
-- autorização permanente do dono -- ver memória do projeto): automação
-- clássica é feature ESTABELECIDA, com histórico de uso real que o follow-up
-- novo ainda não tem -- o objetivo aqui é um teto de SEGURANÇA contra abuso
-- flagrante (rajada de milhares em minutos), nunca restringir uso normal.
-- Resource próprio ('automation_send_volume_monthly'), separado do
-- 'pipeline_followup_volume_monthly' -- são features arquiteturalmente
-- distintas (triggers vs pipeline_followup_rules), mesmo reusando a MESMA
-- actionSendWhatsApp/actionSendEmail por baixo.
CREATE TABLE IF NOT EXISTS public.automation_send_volume_counter (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  month_start date NOT NULL,
  sent_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month_start)
);

ALTER TABLE public.automation_send_volume_counter ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.claim_automation_send_volume_slot(p_org_id uuid)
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
  v_limit := public.plan_resource_limit(coalesce(v_plan, ''), 'automation_send_volume_monthly');

  INSERT INTO public.automation_send_volume_counter (org_id, month_start, sent_count, updated_at)
  VALUES (p_org_id, v_month, 1, now())
  ON CONFLICT (org_id, month_start)
    DO UPDATE SET sent_count = public.automation_send_volume_counter.sent_count + 1, updated_at = now()
  RETURNING sent_count INTO v_new_count;

  IF v_new_count > v_limit THEN
    UPDATE public.automation_send_volume_counter
      SET sent_count = sent_count - 1, updated_at = now()
      WHERE org_id = p_org_id AND month_start = v_month;
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_automation_send_volume_slot(uuid) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.claim_automation_send_volume_slot(uuid) IS
  'Reivindica atomicamente 1 slot do teto mensal de automação clássica '
  '(recurso automation_send_volume_monthly, migration 560) via upsert em '
  'automation_send_volume_counter -- mesmo padrão de claim_pipeline_followup_volume_slot '
  '(migration 558). Chamado só pelo trigger-processor (service role) antes '
  'de send_whatsapp/send_email de uma automação clássica (nunca pro '
  'follow-up por estágio, que já tem seu próprio teto separado).';

-- CASE INTEIRO colado da definição VIVA (pg_get_functiondef), confirmado
-- idêntico à migration 553 antes de reescrever -- só o branch novo é
-- adicionado ao final, antes do ELSE 0 (lição do CLAUDE.md sobre
-- CREATE OR REPLACE perder lógica de versões anteriores).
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
    -- Recurso novo (migration 560): envios reais de automação CLÁSSICA por
    -- mês, por org (send_whatsapp + send_email juntos, action_type de
    -- `triggers` -- nunca follow-up, que tem seu próprio teto separado).
    -- Números generosos de propósito (ver comentário no topo do arquivo):
    -- feature estabelecida, teto de segurança contra abuso flagrante, não
    -- pra restringir uso normal.
    WHEN p_resource = 'automation_send_volume_monthly' THEN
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
  'pipeline_followup_volume_monthly, automation_send_volume_monthly '
  '(migration 560, teto de volume mensal de automação CLÁSSICA -- '
  'send_whatsapp/send_email via triggers, separado do follow-up). '
  'ATENÇÃO ao reescrever esta função: colar o CASE inteiro da definição '
  'viva (pg_get_functiondef), nunca só da migration mais antiga que a '
  'criou -- histórico de incidentes reais de perda de lógica nesta MESMA '
  'função (migrations 230, 417, 455, e a divergência entre a 524 e a 535 '
  'achada ao escrever a 553).';
