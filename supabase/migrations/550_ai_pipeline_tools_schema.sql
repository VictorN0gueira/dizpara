-- Migration 550: IA qualificadora por ferramentas (Plano 2/3) -- toggle por
-- org + regras por estágio. Ver
-- docs/superpowers/specs/2026-10-01-ia-qualificadora-tools-design.md.
--
-- Default false: ninguém que já usa a IA hoje tem o comportamento alterado
-- até a própria org ligar explicitamente (decisão de rollout da spec). O
-- trigger-processor só monta o array `tools` quando isto é true.
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS ai_pipeline_tools_enabled boolean NOT NULL DEFAULT false;

-- Regras por (org, estágio). Estágio sem linha aqui NÃO fica "sem regra":
-- o motor aplica o default da spec (4 capacidades ligadas + instrução
-- equivalente ao modo clássico), ver trigger-processor/ai-tools-schema.ts.
--
-- `status` NÃO é FK: estágio de sistema pode não ter linha física em
-- pipeline_stages (ex.: 'vendido', migration 546). Linha órfã de estágio
-- customizado excluído é inofensiva -- nenhum lead pode estar num estágio
-- excluído (validate_lead_status, migration 547) e o slug custom_xxxxxxxx
-- nunca é reaproveitado (generate_pipeline_stage_slug checa colisão contra
-- todas as linhas da org, inclusive soft-deletadas).
CREATE TABLE IF NOT EXISTS public.ai_pipeline_stage_rules (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  status text NOT NULL,
  instructions text,
  can_move_stage boolean NOT NULL DEFAULT true,
  can_tag boolean NOT NULL DEFAULT true,
  can_edit_lead boolean NOT NULL DEFAULT true,
  can_add_note boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, status),
  -- Mesmo formato de pipeline_stages.status / leads.status (migrations 546/547).
  CONSTRAINT ai_pipeline_stage_rules_status_format CHECK (status ~ '^[a-z0-9_]{1,40}$'),
  -- Limite da UI (mesmo dos prints de referência). O banco é quem barra de
  -- verdade -- a UI é conveniência (CLAUDE.md).
  CONSTRAINT ai_pipeline_stage_rules_instructions_len CHECK (instructions IS NULL OR char_length(instructions) <= 500)
);

DROP TRIGGER IF EXISTS ai_pipeline_stage_rules_updated_at ON public.ai_pipeline_stage_rules;
CREATE TRIGGER ai_pipeline_stage_rules_updated_at
  BEFORE UPDATE ON public.ai_pipeline_stage_rules
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- Owner/admin pra tudo (mesmo recorte de email_configs, migration 143): a
-- seção de Configurações só aparece pra eles, e as regras mudam o que a IA
-- faz com o funil da equipe inteira. O motor lê com service_role (bypassa RLS).
ALTER TABLE public.ai_pipeline_stage_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ai_pipeline_stage_rules_admin_only" ON public.ai_pipeline_stage_rules;
CREATE POLICY "ai_pipeline_stage_rules_admin_only" ON public.ai_pipeline_stage_rules
  FOR ALL TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

-- Nomeia as 3 roles (CLAUDE.md: REVOKE sem anon/authenticated explícitos é
-- no-op neste projeto por causa do ALTER DEFAULT PRIVILEGES).
REVOKE ALL ON TABLE public.ai_pipeline_stage_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_pipeline_stage_rules TO authenticated;
GRANT ALL ON TABLE public.ai_pipeline_stage_rules TO service_role;

-- Toggle via RPC: UPDATE direto em organizations está fechado pra clientes
-- desde a migration 035 (bypass de plano/limite via DevTools).
CREATE OR REPLACE FUNCTION public.set_ai_pipeline_tools_enabled(p_enabled boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  v_org_id := public.my_org_id();
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- COALESCE é obrigatório: my_org_role() NULL faria `NULL NOT IN (...)`
  -- avaliar NULL, o IF tratar como falso e a checagem ser pulada em silêncio.
  IF COALESCE(public.my_org_role(), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas o dono ou um admin da organização pode alterar a IA de pipeline'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'p_enabled não pode ser nulo' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.organizations SET ai_pipeline_tools_enabled = p_enabled WHERE id = v_org_id;
  RETURN p_enabled;
END;
$$;

REVOKE ALL ON FUNCTION public.set_ai_pipeline_tools_enabled(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_ai_pipeline_tools_enabled(boolean) TO authenticated;
