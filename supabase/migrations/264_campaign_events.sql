-- Tabela de log cronológico de eventos de campanha — histórico persistido
-- (pausas, retomadas, lotes enviados, disparos de circuit breaker/sentinela)
-- que hoje só existe como notificação transiente (sino) ou não existe.
-- org_id denormalizado na própria linha (evita join a cada leitura da timeline).

CREATE TABLE public.campaign_events (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  campaign_id  uuid        NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  org_id       uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  step_id      uuid        REFERENCES public.campaign_steps(id) ON DELETE SET NULL,
  event_type   text        NOT NULL,
  severity     text        NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'error', 'success')),
  message      text,
  metadata     jsonb       NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_campaign_events_campaign_created ON public.campaign_events (campaign_id, created_at DESC);
CREATE INDEX idx_campaign_events_org_created ON public.campaign_events (org_id, created_at DESC);
CREATE INDEX idx_campaign_events_campaign_type ON public.campaign_events (campaign_id, event_type);

ALTER TABLE public.campaign_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "campaign_events_select" ON public.campaign_events
  FOR SELECT
  TO authenticated
  USING (org_id = public.my_org_id());

-- Sem policy de INSERT/UPDATE/DELETE: só service_role (Edge Functions, RPCs
-- SECURITY DEFINER) escreve. authenticated nunca grava evento diretamente.

REVOKE ALL ON public.campaign_events FROM PUBLIC;
GRANT SELECT ON public.campaign_events TO authenticated;
