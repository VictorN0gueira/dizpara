-- Migration 287: form_events — rastreamento de conversão dos Formulários de
-- Captura (Fase 1 do plano de melhoria de formulários: visitas, passos, envios).
-- Append-only: sem policy de INSERT/UPDATE/DELETE — com RLS ativa e nenhuma
-- policy para esses comandos, o Postgres nega para todo mundo exceto quem faz
-- bypass de RLS (service_role, usado pela Edge Function). O cliente nunca
-- grava direto na tabela.
CREATE TABLE public.form_events (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id    UUID        NOT NULL REFERENCES public.capture_forms(id) ON DELETE CASCADE,
  org_id     UUID        NOT NULL,
  event_type TEXT        NOT NULL CHECK (event_type IN ('view', 'step', 'submit')),
  step_index INTEGER,
  session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_form_events_form_created ON public.form_events(form_id, created_at);
CREATE INDEX idx_form_events_form_type    ON public.form_events(form_id, event_type);

ALTER TABLE public.form_events ENABLE ROW LEVEL SECURITY;

-- Só a org dona do formulário lê os próprios eventos (analytics em Forms.tsx).
-- Mesmo padrão de policy usado em capture_forms_org_write (migration 051).
CREATE POLICY "form_events_org_read" ON public.form_events
  FOR SELECT
  USING (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));
