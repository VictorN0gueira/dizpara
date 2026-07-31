-- Flow Automations PLUS: editor visual de fluxos tipo N8N/Make/Zapier
-- Isolamento por org via RLS (my_org_id()), acesso restrito a admins

-- ============================================================
-- Tabela principal: metadados + grafo em JSONB
-- ============================================================
CREATE TABLE IF NOT EXISTS public.flow_automations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name         text NOT NULL,
  description  text,
  enabled      boolean NOT NULL DEFAULT false,
  nodes        jsonb NOT NULL DEFAULT '[]',
  edges        jsonb NOT NULL DEFAULT '[]',
  viewport     jsonb NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1}',
  trigger_type text,  -- denormalizado do nó trigger para query rápida (NULL = só manual)
  run_count    integer NOT NULL DEFAULT 0,
  last_run_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.flow_automations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "flow_automations_isolation"
  ON public.flow_automations
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_flow_automations_org_enabled
  ON public.flow_automations(org_id, enabled);

CREATE INDEX IF NOT EXISTS idx_flow_automations_org_trigger
  ON public.flow_automations(org_id, trigger_type)
  WHERE enabled = true;

-- Realtime habilitado para atualização ao vivo nas telas
ALTER TABLE public.flow_automations REPLICA IDENTITY FULL;
-- Ultimate Code Review Fase 0.4: guarda de idempotência (ver 174).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flow_automations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.flow_automations;
  END IF;
END $$;

-- ============================================================
-- Tabela de logs de execução
-- ============================================================
CREATE TABLE IF NOT EXISTS public.flow_automation_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id      uuid NOT NULL REFERENCES public.flow_automations(id) ON DELETE CASCADE,
  org_id       uuid NOT NULL,
  lead_id      uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  triggered_by text NOT NULL DEFAULT 'system',  -- 'system' | 'manual' | trigger_type
  status       text NOT NULL CHECK (status IN ('running', 'success', 'error', 'skipped')),
  error_msg    text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  duration_ms  integer,
  nodes_log    jsonb NOT NULL DEFAULT '[]'  -- [{node_id, type, status, duration_ms, output}]
);

ALTER TABLE public.flow_automation_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "flow_runs_isolation"
  ON public.flow_automation_runs
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_flow_runs_flow
  ON public.flow_automation_runs(flow_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_flow_runs_org
  ON public.flow_automation_runs(org_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_flow_runs_lead
  ON public.flow_automation_runs(lead_id, started_at DESC)
  WHERE lead_id IS NOT NULL;

-- Realtime para aparecer ao vivo no log de execuções
ALTER TABLE public.flow_automation_runs REPLICA IDENTITY FULL;
-- Ultimate Code Review Fase 0.4: guarda de idempotência (ver 174).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flow_automation_runs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.flow_automation_runs;
  END IF;
END $$;

-- ============================================================
-- Atualizar updated_at automaticamente
-- ============================================================
CREATE OR REPLACE FUNCTION public.update_flow_automations_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER flow_automations_updated_at
  BEFORE UPDATE ON public.flow_automations
  FOR EACH ROW EXECUTE FUNCTION public.update_flow_automations_updated_at();
