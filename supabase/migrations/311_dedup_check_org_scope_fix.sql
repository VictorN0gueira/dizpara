-- Fase 0.2 da auditoria completa (2026-07-28): find_existing_duplicate_keys
-- (migration 303) é SECURITY DEFINER e recebia p_org_id do CLIENTE, sem
-- checar se batia com a org de quem estava chamando. Qualquer usuário
-- autenticado podia passar o org_id de outra empresa e receber de volta
-- quais telefones/domínios da lista dele já existem na base de leads
-- daquela outra org — vazamento cross-tenant via SECURITY DEFINER.
--
-- Fix: remove o parâmetro p_org_id e deriva a org internamente via
-- my_org_id() (mesmo padrão já usado por find_duplicate_leads e outras RPCs
-- SECURITY DEFINER do projeto, ex.: 304_leads_smart_purge_suggestion.sql).
-- Como o parâmetro sai da assinatura, precisa DROP + CREATE (CREATE OR
-- REPLACE não permite mudar a lista de parâmetros).

DROP FUNCTION IF EXISTS public.find_existing_duplicate_keys(uuid, text[], text[]);

CREATE FUNCTION public.find_existing_duplicate_keys(
  p_phones text[],
  p_domains text[]
)
RETURNS TABLE(phone_digits text, domain text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT
    regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') AS phone_digits,
    regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') AS domain
  FROM public.leads l
  WHERE l.org_id = public.my_org_id()
    AND l.status <> 'descartado'
    AND (
      (regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') <> ''
        AND regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') = ANY(p_phones))
      OR (regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') <> ''
        AND regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') = ANY(p_domains))
    );
$$;

REVOKE ALL ON FUNCTION public.find_existing_duplicate_keys(text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_existing_duplicate_keys(text[], text[]) TO authenticated;
