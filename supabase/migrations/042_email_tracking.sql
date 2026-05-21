-- Migration 042: Email tracking — pixel de abertura + rastreamento de cliques
--
-- Adiciona:
-- 1. email_tracking_links: links reescritos por destinatário (para rastrear cliques)
-- 2. increment_lead_score: incremento atômico de score por sinal comportamental
--
-- A edge function 'track' (pública, sem JWT) recebe os hits e atualiza
-- campaign_recipients.status para 'abriu' ou 'clicou'.
-- Deploy: npx supabase functions deploy track --no-verify-jwt --project-ref ekexwfgkvimblauzuybn

-- ============================================================
-- 1. Tabela de links de rastreamento
-- ============================================================
CREATE TABLE IF NOT EXISTS public.email_tracking_links (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID        NOT NULL REFERENCES public.campaign_recipients(id) ON DELETE CASCADE,
  campaign_id  UUID        NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  org_id       UUID        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  original_url TEXT        NOT NULL,
  clicked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_tracking_links_recipient_idx ON public.email_tracking_links(recipient_id);
CREATE INDEX IF NOT EXISTS email_tracking_links_campaign_idx  ON public.email_tracking_links(campaign_id);

ALTER TABLE public.email_tracking_links ENABLE ROW LEVEL SECURITY;

-- Membros da org visualizam seus links
CREATE POLICY "select_own_org" ON public.email_tracking_links
  FOR SELECT USING (org_id = public.my_org_id());

-- Service role insere/atualiza (edge functions track + send-email)
CREATE POLICY "service_all" ON public.email_tracking_links
  FOR ALL USING (true) WITH CHECK (true);

-- ============================================================
-- 2. Incremento atômico do lead score por sinal comportamental
-- ============================================================
-- Sinais: 'email_opened' (+15), 'email_clicked' (+25)
CREATE OR REPLACE FUNCTION public.increment_lead_score(
  p_lead_id UUID,
  p_delta   INTEGER,
  p_factor  TEXT DEFAULT ''
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.leads
  SET lead_score = GREATEST(0, COALESCE(lead_score, 0) + p_delta)
  WHERE id = p_lead_id;
$$;

GRANT EXECUTE ON FUNCTION public.increment_lead_score(UUID, INTEGER, TEXT) TO service_role;
