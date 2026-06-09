-- Migration 166: Índices críticos ausentes + validação de plano para Smart Lists
--
-- ══════════════════════════════════════════════════════════════════════════════
-- 1. ÍNDICES AUSENTES — detectados por auditoria de performance
-- ══════════════════════════════════════════════════════════════════════════════
-- Queries de RLS e relatórios filtram por org_id sem índice simples,
-- forçando seq scan mesmo com índices compostos existentes.

CREATE INDEX IF NOT EXISTS leads_org_id_idx
  ON public.leads(org_id);

CREATE INDEX IF NOT EXISTS whatsapp_messages_org_id_idx
  ON public.whatsapp_messages(org_id);

CREATE INDEX IF NOT EXISTS campaign_logs_org_id_idx
  ON public.campaign_logs(org_id);

-- Índice composto para KanbanColumn (ordena por score DESC, created_at DESC dentro da org)
CREATE INDEX IF NOT EXISTS leads_org_score_created_idx
  ON public.leads(org_id, lead_score DESC NULLS LAST, created_at DESC);

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. SMART LISTS — bloquear INSERT para plano básico
-- ══════════════════════════════════════════════════════════════════════════════
-- Plano básico não inclui Smart Lists. Sem esta validação, usuário basic
-- poderia inserir via POST direto à API contornando o frontend.

CREATE OR REPLACE FUNCTION public.check_smart_list_plan_limit()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_plan text;
BEGIN
  SELECT plan INTO v_plan
    FROM public.organizations
   WHERE id = NEW.org_id;

  IF v_plan = 'basico' THEN
    RAISE EXCEPTION 'SMART_LIST_NOT_ALLOWED'
      USING DETAIL = 'Smart Lists não estão disponíveis no plano Básico.',
            HINT   = 'Faça upgrade para o plano Starter ou superior.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_smart_list_plan ON public.smart_lists;
CREATE TRIGGER enforce_smart_list_plan
  BEFORE INSERT ON public.smart_lists
  FOR EACH ROW EXECUTE FUNCTION public.check_smart_list_plan_limit();

REVOKE ALL ON FUNCTION public.check_smart_list_plan_limit() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.check_smart_list_plan_limit() FROM authenticated;
REVOKE ALL ON FUNCTION public.check_smart_list_plan_limit() FROM anon;
