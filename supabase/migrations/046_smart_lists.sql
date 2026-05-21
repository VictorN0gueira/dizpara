-- Sprint 6: Smart Lists (Segmentação Dinâmica)
CREATE TABLE IF NOT EXISTS public.smart_lists (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     UUID        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name       TEXT        NOT NULL,
  color      TEXT        NOT NULL DEFAULT '#3B82F6',
  filters    JSONB       NOT NULL DEFAULT '{"operator":"AND","rules":[]}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.smart_lists ENABLE ROW LEVEL SECURITY;

CREATE POLICY "smart_lists_org" ON public.smart_lists
  USING (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));

CREATE INDEX IF NOT EXISTS smart_lists_org_id_idx ON public.smart_lists(org_id);
