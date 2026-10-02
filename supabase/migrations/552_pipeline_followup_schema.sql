-- Migration 552: Follow-up configurável por estágio do pipeline (Plano 3/3).
-- Ver docs/superpowers/specs/2026-10-01-pipeline-followup-design.md.
--
-- 2 tabelas: a regra que o usuário configura (1 por estágio+canal) e o
-- agendamento por lead (criado quando o lead entra num estágio com regra
-- 'inactivity'; o caminho 'immediate' NÃO cria agendamento pendente --
-- insere direto com status='sent', só pra contar no teto de volume/mês,
-- ver Task 5/comentário em pipeline-followup-handlers.ts).
CREATE TABLE IF NOT EXISTS public.pipeline_followup_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Slug do estágio (sistema ou customizado) -- mesmo padrão de
  -- ai_pipeline_stage_rules.status (migration 550): NÃO é FK física,
  -- porque estágio de sistema pode não ter linha em pipeline_stages.
  status text NOT NULL CHECK (status ~ '^[a-z0-9_]{1,40}$'),
  trigger_type text NOT NULL CHECK (trigger_type IN ('immediate', 'inactivity')),
  delay_hours integer CHECK (delay_hours IS NULL OR delay_hours > 0),
  repeat_interval_hours integer CHECK (repeat_interval_hours IS NULL OR repeat_interval_hours > 0),
  -- Teto superior acrescentado na revisão final (micro-ajuste pós-Task 16):
  -- o Fix 7 só validava max_attempts<=10 no frontend
  -- (validateFollowupRuleInput) -- convenção do projeto é nunca confiar só
  -- em checagem de frontend pra limite, sempre espelhar no banco também.
  max_attempts integer NOT NULL DEFAULT 1 CHECK (max_attempts >= 1 AND max_attempts <= 10),
  channel_type text NOT NULL CHECK (channel_type IN ('email', 'whatsapp')),
  -- RESTRICT, não SET NULL (fix da review Task 1): o CHECK
  -- pipeline_followup_rules_channel_shape abaixo EXIGE email_config_id/
  -- instance_id preenchido conforme channel_type -- SET NULL numa exclusão
  -- de email_configs/whatsapp_instances ainda referenciado violaria esse
  -- CHECK na hora, gerando um check_violation confuso numa tabela
  -- aparentemente sem relação. RESTRICT falha com erro de FK claro
  -- ("ainda referenciada por pipeline_followup_rules") -- mesmo padrão já
  -- usado nas migrations 199/516 pra FK de dependência crítica.
  email_config_id uuid REFERENCES public.email_configs(id) ON DELETE RESTRICT,
  instance_id uuid REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT,
  message_body text NOT NULL CHECK (char_length(message_body) <= 2000),
  whatsapp_template_id uuid REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- 'inactivity' exige delay_hours; 'immediate' não pode ter delay_hours
  -- nem repeat_interval_hours (não tem conceito de "repetir" -- é reativo
  -- a um evento que só acontece uma vez por entrada no estágio).
  CONSTRAINT pipeline_followup_rules_trigger_shape CHECK (
    (trigger_type = 'immediate' AND delay_hours IS NULL AND repeat_interval_hours IS NULL)
    OR
    (trigger_type = 'inactivity' AND delay_hours IS NOT NULL)
  ),
  CONSTRAINT pipeline_followup_rules_channel_shape CHECK (
    (channel_type = 'email' AND email_config_id IS NOT NULL AND instance_id IS NULL)
    OR
    (channel_type = 'whatsapp' AND instance_id IS NOT NULL AND email_config_id IS NULL)
  )
);

DROP TRIGGER IF EXISTS pipeline_followup_rules_updated_at ON public.pipeline_followup_rules;
CREATE TRIGGER pipeline_followup_rules_updated_at
  BEFORE UPDATE ON public.pipeline_followup_rules
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE INDEX IF NOT EXISTS idx_pipeline_followup_rules_org_status
  ON public.pipeline_followup_rules (org_id, status) WHERE is_active;

-- Índices de FK (fix da review Task 1) -- nenhuma delas tinha índice
-- próprio além da PK/índice composto acima.
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_rules_email_config
  ON public.pipeline_followup_rules (email_config_id) WHERE email_config_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_rules_instance
  ON public.pipeline_followup_rules (instance_id) WHERE instance_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_rules_template
  ON public.pipeline_followup_rules (whatsapp_template_id) WHERE whatsapp_template_id IS NOT NULL;

-- 1 linha por (lead, regra) com follow-up agendado ou já processado.
-- Caminho 'immediate': inserida já com status='sent' (ver comentário acima).
-- Caminho 'inactivity': inserida com status='pending', scheduled_for no
-- futuro; o cron (migration 554) processa.
CREATE TABLE IF NOT EXISTS public.pipeline_followup_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES public.pipeline_followup_rules(id) ON DELETE CASCADE,
  scheduled_for timestamptz NOT NULL,
  attempts_sent integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled', 'exhausted')),
  last_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_due
  ON public.pipeline_followup_schedule (scheduled_for) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_lead
  ON public.pipeline_followup_schedule (lead_id) WHERE status = 'pending';
-- Fix 10 (IMPORTANT, review final whole-branch): o índice acima é PARCIAL
-- (só status='pending') -- útil pra "agendamentos pendentes de um lead
-- específico" (query mais seletiva, mantido), mas o FK
-- `lead_id REFERENCES leads(id) ON DELETE CASCADE` precisa achar linhas em
-- QUALQUER status quando um lead é excluído (inclusive sent/cancelled/
-- exhausted, que o parcial não cobre) -- sem um índice completo, excluir um
-- lead força table scan nesta tabela, que cresce por design (1 linha por
-- envio/tentativa, nunca purgada).
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_lead_all
  ON public.pipeline_followup_schedule (lead_id);
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_volume
  ON public.pipeline_followup_schedule (org_id, last_sent_at) WHERE status = 'sent';
-- Fix da review Task 1: rule_id tem ON DELETE CASCADE e a tabela cresce por
-- design -- sem índice, excluir uma regra faz table scan completo pra achar
-- os agendamentos a cascatear.
CREATE INDEX IF NOT EXISTS idx_pipeline_followup_schedule_rule
  ON public.pipeline_followup_schedule (rule_id);

-- RLS: owner/admin pra tudo (mesmo recorte de ai_pipeline_stage_rules,
-- migration 550) -- a UI de follow-up só aparece pra eles, e as regras
-- mudam o que é enviado em nome da equipe inteira. O motor (cron +
-- trigger-processor) lê/escreve com service_role (bypassa RLS).
ALTER TABLE public.pipeline_followup_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "pipeline_followup_rules_admin_only" ON public.pipeline_followup_rules;
CREATE POLICY "pipeline_followup_rules_admin_only" ON public.pipeline_followup_rules
  FOR ALL TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

ALTER TABLE public.pipeline_followup_schedule ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "pipeline_followup_schedule_admin_read" ON public.pipeline_followup_schedule;
-- Só leitura pro cliente (histórico/depuração) -- toda escrita é do motor via service_role.
CREATE POLICY "pipeline_followup_schedule_admin_read" ON public.pipeline_followup_schedule
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

REVOKE ALL ON TABLE public.pipeline_followup_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pipeline_followup_rules TO authenticated;
GRANT ALL ON TABLE public.pipeline_followup_rules TO service_role;

REVOKE ALL ON TABLE public.pipeline_followup_schedule FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.pipeline_followup_schedule TO authenticated;
GRANT ALL ON TABLE public.pipeline_followup_schedule TO service_role;

-- Limite de plano (dimensão 1/2: quantidade de regras ATIVAS). Trigger de
-- banco, nunca só frontend (convenção do projeto) -- a 2a dimensão (volume
-- mensal) é enforçada no motor de envio, não aqui (ver Task 5).
CREATE OR REPLACE FUNCTION public.enforce_pipeline_followup_rules_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan text;
  v_limit integer;
  v_count integer;
BEGIN
  IF NEW.is_active IS DISTINCT FROM true THEN
    RETURN NEW;
  END IF;

  SELECT plan INTO v_plan FROM public.organizations WHERE id = NEW.org_id;
  v_limit := public.plan_resource_limit(v_plan, 'pipeline_followup_rules');

  -- FOR UPDATE na linha da org serializa INSERTs concorrentes da mesma org
  -- (lição do CLAUDE.md: FOR SHARE não serializa, já causou bug real --
  -- migrations 231/493). Trava a linha de organizations antes de contar.
  PERFORM 1 FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;

  SELECT count(*) INTO v_count
  FROM public.pipeline_followup_rules
  WHERE org_id = NEW.org_id AND is_active = true AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % regras de follow-up ativas atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_pipeline_followup_rules_limit ON public.pipeline_followup_rules;
CREATE TRIGGER trg_enforce_pipeline_followup_rules_limit
  BEFORE INSERT OR UPDATE OF is_active ON public.pipeline_followup_rules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_pipeline_followup_rules_limit();
