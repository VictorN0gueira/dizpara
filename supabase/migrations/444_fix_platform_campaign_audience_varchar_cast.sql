-- Hotfix (achado na verificação ao vivo da Frente 3, migration 442):
-- platform_campaign_audience() falhava com "structure of query does not
-- match function result type". Causa raiz: auth.users.email é
-- `character varying`, não `text` — ao ser selecionado sem cast explícito na
-- CTE profile_emails, a coluna final saía como varchar, violando o contrato
-- RETURNS TABLE (email text, ...). O lado de landing_leads.email (já `text`
-- na migration 440) nunca teve esse problema.
CREATE OR REPLACE FUNCTION public.platform_campaign_audience()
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
