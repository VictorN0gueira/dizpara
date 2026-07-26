-- Fase 8.5 do plano de melhorias de Leads: "Deduplicar por similaridade no
-- momento do import ataca a causa do inchaço" — hoje a dedupe de import
-- (importLeadsBatch.ts) só pega source_id idêntico (email OU telefone
-- normalizado). Um mesmo negócio importado de duas planilhas com o telefone
-- em formatos diferentes ou usando e-mail como chave numa e telefone na
-- outra entra duas vezes.
--
-- Escopo deliberadamente conservador: só telefone (dígitos) e domínio do
-- site EXATOS contam como duplicado aqui — a mesma certeza de source_id,
-- só olhando os dois campos junto em vez de escolher um. NÃO usa a
-- similaridade de nome+cidade (trigram) do find_duplicate_leads — aquele
-- critério é fuzzy (score pode ser 0.5) e correto pra REVISÃO HUMANA
-- ("Detectar duplicados"), mas arriscado demais pra BLOQUEIO AUTOMÁTICO e
-- silencioso: um falso positivo aqui perde um lead real pra sempre, sem
-- ninguém nunca saber. Duas franquias do mesmo nome na mesma cidade são
-- negócios diferentes — telefone/domínio iguais não têm essa ambiguidade.
CREATE OR REPLACE FUNCTION public.find_existing_duplicate_keys(
  p_org_id uuid,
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
  WHERE l.org_id = p_org_id
    AND l.status <> 'descartado'
    AND (
      (regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') <> ''
        AND regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') = ANY(p_phones))
      OR (regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') <> ''
        AND regexp_replace(lower(coalesce(l.website, '')), '^https?://(www\.)?|/.*$', '', 'g') = ANY(p_domains))
    );
$$;

REVOKE ALL ON FUNCTION public.find_existing_duplicate_keys(uuid, text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_existing_duplicate_keys(uuid, text[], text[]) TO authenticated;
