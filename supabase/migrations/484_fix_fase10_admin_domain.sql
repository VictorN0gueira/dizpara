-- Migration 484 — Fase 10 da mega-auditoria "de cabo a rabo" (2026-09-05):
-- Admin Blog CMS / Admin Sistema / Admin Campanhas de Plataforma.
--
-- ── 1) ALTO: "Marcar como resolvido" no feed de erros (/admin/sistema)
--    está 100% quebrado em produção — a policy de RLS de UPDATE existe
--    desde a migration 439, mas nunca houve GRANT UPDATE de verdade pra
--    authenticated (só GRANT SELECT, migration 431). Todo clique falha com
--    "permission denied for table platform_error_log", silenciosamente (o
--    componente só reverte o estado local, sem toast de erro).
GRANT UPDATE (resolved_at, resolved_by) ON public.platform_error_log TO authenticated;

-- ── 2) MÉDIO (consistência/defesa em profundidade): admin_campaign_pipeline_health()
--    revogava só de PUBLIC, sem nomear anon explicitamente — mesmo padrão
--    sistêmico documentado no CLAUDE.md. Não explorável hoje (a função tem
--    guard interno is_platform_admin() como primeira linha), mas alinhando
--    por consistência com as outras 7 RPCs do mesmo painel.
REVOKE ALL ON FUNCTION public.admin_campaign_pipeline_health() FROM anon;

-- ── 3) ALTO: send-platform-campaign não tinha nenhuma trava contra execução
--    concorrente pro mesmo template — timeout de rede + novo clique, ou
--    duas abas abertas, recalculam a audiência inteira e reenviam do zero
--    pra quem já recebeu. Nova coluna usada como lease (30min) pela Edge
--    Function via UPDATE condicional atômico antes de montar a audiência.
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN IF NOT EXISTS sending_started_at timestamptz;

-- ── 4) ALTO (LGPD): platform_campaign_audience() dava preferência a
--    profiles.email_marketing_opt_in sobre landing_leads só quando AMBAS as
--    linhas existiam (o DISTINCT ON prefere 'profile'), mas um usuário que
--    desligou o opt-in em profiles (email_marketing_opt_in = false) tem sua
--    linha excluída da CTE profile_emails por completo — se o cron diário de
--    limpeza (migration 443) ainda não rodou pra aquele e-mail, ou está
--    indisponível (o próprio arquivo da 443 prevê "pg_cron não disponível"
--    como falha silenciosa), o landing_lead residual continua elegível.
--    Corrigido suprimindo na própria query, não dependendo do cron
--    assíncrono: nenhum e-mail que já tem conta real (auth.users) é
--    elegível pela origem landing_lead — profiles é sempre a fonte de
--    verdade pra quem já é usuário registrado.
CREATE OR REPLACE FUNCTION public.platform_campaign_audience(
  p_org_ids uuid[] DEFAULT NULL,
  p_include_landing_leads boolean DEFAULT true
)
RETURNS TABLE (email text, origin text, ref_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH profile_emails AS (
    SELECT u.email::text AS email, p.id AS profile_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.email_marketing_opt_in = true AND u.email IS NOT NULL
      AND (p_org_ids IS NULL OR p.org_id = ANY(p_org_ids))
  ),
  combined AS (
    SELECT lower(pe.email) AS email_lower, pe.email AS email_out, 'profile'::text AS origin_out, pe.profile_id AS ref_id_out
    FROM profile_emails pe
    UNION ALL
    SELECT lower(ll.email), ll.email, 'landing_lead'::text, ll.id
    FROM public.landing_leads ll
    WHERE p_include_landing_leads = true
      AND ll.subscribed_newsletter = true AND ll.unsubscribed = false
      AND NOT EXISTS (SELECT 1 FROM auth.users u2 WHERE lower(u2.email) = lower(ll.email))
  )
  SELECT DISTINCT ON (c.email_lower) c.email_out, c.origin_out, c.ref_id_out
  FROM combined c
  ORDER BY c.email_lower, (c.origin_out = 'profile') DESC;
END;
$$;
