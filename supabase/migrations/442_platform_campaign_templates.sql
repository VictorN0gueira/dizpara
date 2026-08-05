-- Frente 3 de 3 (templates + envio de campanha pelo superadmin) — consome as
-- duas preferências já construídas nas Frentes 1/2 (landing_leads.subscribed_
-- newsletter/unsubscribed e profiles.email_marketing_opt_in). Ver spec em
-- docs/superpowers/specs/2026-08-05-platform-campaign-templates-design.md.

-- ── platform_campaign_templates ─────────────────────────────────────────
CREATE TABLE public.platform_campaign_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category    text NOT NULL CHECK (category IN ('promocao', 'novidade', 'atualizacao', 'outro')),
  subject     text NOT NULL,
  html_body   text NOT NULL,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.platform_campaign_templates ENABLE ROW LEVEL SECURITY;

-- CRUD direto do cliente (mesmo padrão de profiles/platform_admins lidos
-- direto pelo AdminUsers.tsx) — a única defesa real é a RLS abaixo.
CREATE POLICY "platform_admins_manage_campaign_templates" ON public.platform_campaign_templates
  FOR ALL USING (is_platform_admin()) WITH CHECK (is_platform_admin());

REVOKE ALL ON public.platform_campaign_templates FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_campaign_templates TO authenticated;

CREATE OR REPLACE FUNCTION public.update_platform_campaign_templates_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER platform_campaign_templates_updated_at
  BEFORE UPDATE ON public.platform_campaign_templates
  FOR EACH ROW EXECUTE FUNCTION public.update_platform_campaign_templates_updated_at();

-- ── platform_campaign_sends (histórico de disparos) ─────────────────────
CREATE TABLE public.platform_campaign_sends (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id      uuid NOT NULL REFERENCES public.platform_campaign_templates(id) ON DELETE CASCADE,
  sent_by          uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  recipient_count  integer NOT NULL,
  success_count    integer NOT NULL,
  failure_count    integer NOT NULL
);
CREATE INDEX platform_campaign_sends_sent_at_idx ON public.platform_campaign_sends (sent_at DESC);

ALTER TABLE public.platform_campaign_sends ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_campaign_sends" ON public.platform_campaign_sends
  FOR SELECT USING (is_platform_admin());

-- Só a Edge Function (service_role) insere — o histórico é somente-leitura
-- pro cliente, mesmo padrão de platform_error_log (migration 431).
REVOKE ALL ON public.platform_campaign_sends FROM anon, authenticated;
GRANT SELECT ON public.platform_campaign_sends TO authenticated;
GRANT INSERT ON public.platform_campaign_sends TO service_role;

-- ── platform_campaign_audience() ────────────────────────────────────────
-- Só chamada pela Edge Function send-platform-campaign via service_role —
-- não gated por is_platform_admin() porque auth.uid() é NULL numa conexão
-- service_role (a checagem real já aconteceu em requireAdmin() na function).
-- Mesmo raciocínio de check_wa_reconcile_cron_health()/cleanup_unconfirmed_
-- users() (migrations 438/148): GRANT restrito a service_role já é a defesa.
--
-- Dedup por e-mail: se a mesma pessoa está em landing_leads E em profiles
-- (comprou depois de deixar o e-mail na Landing), conta uma vez só,
-- preferindo a origem 'profile' — é o link de descadastro que continua
-- válido (a linha de landing_leads dela é limpa pela Task 2, cleanup de
-- convertidos).
CREATE OR REPLACE FUNCTION public.platform_campaign_audience()
RETURNS TABLE (email text, origin text, ref_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH profile_emails AS (
    SELECT u.email AS email, p.id AS profile_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.email_marketing_opt_in = true AND u.email IS NOT NULL
  ),
  combined AS (
    SELECT lower(pe.email) AS email_lower, pe.email AS email_out, 'profile'::text AS origin_out, pe.profile_id AS ref_id_out
    FROM profile_emails pe
    UNION ALL
    SELECT lower(ll.email), ll.email, 'landing_lead'::text, ll.id
    FROM public.landing_leads ll
    WHERE ll.subscribed_newsletter = true AND ll.unsubscribed = false
  )
  SELECT DISTINCT ON (c.email_lower) c.email_out, c.origin_out, c.ref_id_out
  FROM combined c
  ORDER BY c.email_lower, (c.origin_out = 'profile') DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_campaign_audience() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_campaign_audience() TO service_role;
