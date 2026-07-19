-- Historico de versoes salvas manualmente de um fluxo (Fluxos Plus).
-- So save manual gera versao (autosave nao); mantem so as ultimas 20 por fluxo via trigger.

CREATE TABLE IF NOT EXISTS public.flow_automation_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id       uuid NOT NULL REFERENCES public.flow_automations(id) ON DELETE CASCADE,
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  nodes         jsonb NOT NULL,
  edges         jsonb NOT NULL,
  viewport      jsonb NOT NULL,
  trigger_type  text,
  trigger_types text[],
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.flow_automation_versions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "flow_automation_versions_isolation"
  ON public.flow_automation_versions
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_flow_versions_flow
  ON public.flow_automation_versions(flow_id, created_at DESC);

-- Mantem so as ultimas 20 versoes por flow_id -- roda apos cada insert.
CREATE OR REPLACE FUNCTION public.trim_flow_automation_versions()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.flow_automation_versions
  WHERE flow_id = NEW.flow_id
    AND id NOT IN (
      SELECT id FROM public.flow_automation_versions
      WHERE flow_id = NEW.flow_id
      ORDER BY created_at DESC
      LIMIT 20
    );
  RETURN NEW;
END;
$$;

CREATE TRIGGER flow_automation_versions_trim
  AFTER INSERT ON public.flow_automation_versions
  FOR EACH ROW EXECUTE FUNCTION public.trim_flow_automation_versions();
