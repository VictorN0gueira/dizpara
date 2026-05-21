-- Migration 048: Formulário público de captura de leads
CREATE TABLE IF NOT EXISTS public.capture_forms (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  slug                 TEXT        NOT NULL UNIQUE,
  title                TEXT        NOT NULL DEFAULT 'Fale Conosco',
  description          TEXT,
  fields               JSONB       NOT NULL DEFAULT '[{"key":"name","label":"Nome","type":"text","required":true},{"key":"email","label":"E-mail","type":"email","required":false},{"key":"phone","label":"Telefone","type":"phone","required":false}]',
  theme_color          TEXT        NOT NULL DEFAULT '#0A0A93',
  active               BOOLEAN     NOT NULL DEFAULT TRUE,
  confirmation_message TEXT        NOT NULL DEFAULT 'Obrigado! Entraremos em contato em breve.',
  redirect_url         TEXT,
  submit_count         INTEGER     NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.capture_forms ENABLE ROW LEVEL SECURITY;

-- Membros da org gerenciam seus formulários
CREATE POLICY "capture_forms_org_manage" ON public.capture_forms
  USING (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));

-- Qualquer cliente (anon) pode ler formulários ativos — necessário para a página pública /f/:slug
CREATE POLICY "capture_forms_public_read" ON public.capture_forms
  FOR SELECT USING (active = TRUE);

-- RPC para incrementar submit_count atomicamente
CREATE OR REPLACE FUNCTION public.increment_form_submit(p_form_id UUID)
RETURNS void LANGUAGE SQL SECURITY DEFINER AS $$
  UPDATE public.capture_forms
  SET submit_count = submit_count + 1, updated_at = now()
  WHERE id = p_form_id;
$$;
