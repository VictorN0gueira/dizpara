-- Envio de campanha filtrado por org (testes controlados) — ver
-- docs/superpowers/specs/2026-08-05-campaign-send-org-filter-design.md.
--
-- DROP explícito antes do CREATE: a versão antiga (0 parâmetros) e a nova
-- (2 parâmetros, ambos com DEFAULT) são overloads DISTINTOS pro Postgres —
-- sem o DROP, uma chamada platform_campaign_audience() no futuro ficaria
-- ambígua entre as duas.
DROP FUNCTION IF EXISTS public.platform_campaign_audience();

-- p_org_ids IS NULL (omitido) → sem restrição de org, igual comportamento
-- de hoje. p_org_ids preenchido (mesmo com array vazio) → só perfis dessas
-- orgs — array vazio restringe pra ZERO perfis, de propósito (é o caso de
-- "modo orgs específicas, nada selecionado ainda").
-- p_include_landing_leads = false → a branch de landing_leads é omitida.
CREATE FUNCTION public.platform_campaign_audience(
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
  )
  SELECT DISTINCT ON (c.email_lower) c.email_out, c.origin_out, c.ref_id_out
  FROM combined c
  ORDER BY c.email_lower, (c.origin_out = 'profile') DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_campaign_audience(uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_campaign_audience(uuid[], boolean) TO service_role;
