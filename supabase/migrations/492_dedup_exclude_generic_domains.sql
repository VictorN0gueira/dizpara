-- Migration 492: exclui domínios genéricos (rede social/link-in-bio) da
-- detecção de duplicados por "mesmo site".
--
-- Achado (2026-09-06), a partir de um print real do usuário mostrando pares
-- "estranhos" em Prováveis Duplicados (ex.: "Vasto Restaurante Recife" e
-- "Coco Bambu Shopping Recife" marcados como duplicados): investigação ao
-- vivo mostrou que find_duplicate_leads() e find_existing_duplicate_keys()
-- estão corretos (org-scoped via my_org_id(), status<>'descartado', live
-- def bate com o git) — a causa raiz é que MUITOS leads pequenos usam o
-- Instagram como "site" (ex. https://instagram.com/negocio), e depois de
-- normalizar (^https?://(www\.)?|/.*$) o domínio vira só "instagram.com"
-- pra qualquer um deles. Confirmado ao vivo: 11 leads distintos na org de
-- teste compartilham "instagram.com" — sozinho isso gera C(11,2)=55 pares
-- falsos de "mesmo_site" (dos 58 totais), inflando o ruído em
-- find_duplicate_leads() (empurra pra fora do top-100 pares mais
-- relevantes, já que mesmo_site tem score 0.95, acima de todo nome_similar)
-- E causando um bug mais sério em find_existing_duplicate_keys(): qualquer
-- import CSV/Sheets de um lead novo cujo site seja Instagram é SILENCIOSAMENTE
-- descartado como "já existe" se a org já tiver QUALQUER outro lead com site
-- no Instagram — perda de dado real e invisível pro usuário
-- (importLeadsBatch.ts:53-58, `if (isDup) skipped++`).
--
-- Fix: os dois lugares que comparam domínio agora excluem uma lista de
-- domínios genéricos conhecidos (redes sociais, link-in-bio, WhatsApp) da
-- contagem como "mesmo site" — esses nunca identificam um negócio
-- específico o suficiente pra servir de sinal de duplicata. Telefone e
-- nome+cidade continuam inalterados (não têm esse mesmo problema estrutural
-- de "valor genérico compartilhado por muitos negócios distintos").

CREATE OR REPLACE FUNCTION public.find_duplicate_leads(p_limit int DEFAULT 100)
RETURNS TABLE(
  lead_id_a uuid, lead_name_a text,
  lead_id_b uuid, lead_name_b text,
  match_reason text, score real
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH base AS (
    SELECT id, name, city,
           regexp_replace(coalesce(phone, ''), '\D', '', 'g') AS phone_digits,
           regexp_replace(lower(coalesce(website, '')), '^https?://(www\.)?|/.*$', '', 'g') AS domain
    FROM public.leads
    WHERE org_id = public.my_org_id()
      AND status <> 'descartado'
    ORDER BY created_at DESC
    LIMIT 3000
  )
  SELECT
    a.id, a.name, b.id, b.name,
    CASE
      WHEN a.phone_digits <> '' AND a.phone_digits = b.phone_digits THEN 'mesmo_telefone'
      WHEN a.domain <> '' AND a.domain = b.domain
        AND a.domain <> ALL(ARRAY['instagram.com','facebook.com','fb.com','wa.me','api.whatsapp.com','whatsapp.com','linktr.ee','tiktok.com','youtube.com','twitter.com','x.com','linkedin.com'])
        THEN 'mesmo_site'
      ELSE 'nome_similar'
    END AS match_reason,
    CASE
      WHEN a.phone_digits <> '' AND a.phone_digits = b.phone_digits THEN 1.0
      WHEN a.domain <> '' AND a.domain = b.domain
        AND a.domain <> ALL(ARRAY['instagram.com','facebook.com','fb.com','wa.me','api.whatsapp.com','whatsapp.com','linktr.ee','tiktok.com','youtube.com','twitter.com','x.com','linkedin.com'])
        THEN 0.95
      ELSE similarity(a.name, b.name)
    END::real AS score
  FROM base a
  JOIN base b ON a.id < b.id
  WHERE (a.phone_digits <> '' AND a.phone_digits = b.phone_digits)
     OR (a.domain <> '' AND a.domain = b.domain
         AND a.domain <> ALL(ARRAY['instagram.com','facebook.com','fb.com','wa.me','api.whatsapp.com','whatsapp.com','linktr.ee','tiktok.com','youtube.com','twitter.com','x.com','linkedin.com']))
     OR (a.city IS NOT DISTINCT FROM b.city AND similarity(a.name, b.name) > 0.5)
  ORDER BY score DESC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.find_duplicate_leads(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_duplicate_leads(int) TO authenticated;

CREATE OR REPLACE FUNCTION public.find_existing_duplicate_keys(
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
        AND regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') = ANY(p_domains)
        AND regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') <> ALL(ARRAY['instagram.com','facebook.com','fb.com','wa.me','api.whatsapp.com','whatsapp.com','linktr.ee','tiktok.com','youtube.com','twitter.com','x.com','linkedin.com']))
    );
$$;

REVOKE ALL ON FUNCTION public.find_existing_duplicate_keys(text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_existing_duplicate_keys(text[], text[]) TO authenticated;
