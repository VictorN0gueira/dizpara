-- Correção de achados de 3 revisores independentes (database-reviewer,
-- security-reviewer, code-reviewer) na migration 609, antes do deploy real
-- da feature de busca de leads (autocomplete IBGE + raio + top cidades).
-- A tabela foi CONFIRMADA VAZIA em produção antes desta migration (o
-- collect-leads antigo, ainda em produção, não escreve nela) -- nenhuma
-- linha real existe pra perder/migrar.

-- 1) Tabela: default ACL do schema public concede ALL a anon/authenticated
-- em objeto novo (confirmado ao vivo na 609) -- RLS sem policy já bloqueia
-- via PostgREST, mas o padrão documentado do projeto (migration 595) exige
-- REVOKE explícito como defesa em profundidade (a 609 copiou o modelo da
-- migration 116, que é anterior a essa regra).
REVOKE ALL ON TABLE public.city_search_popularity FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.city_search_popularity TO service_role;

-- 2) Formato do código IBGE -- 7 dígitos, 1º dígito de 1 a 5 (região).
-- Achado real de 3 revisores: codigoIbge do payload nunca era validado em
-- lugar nenhum -- a Edge Function agora valida (sanitizeCodigoIbgeList),
-- mas o banco não deveria ser a única barreira contra lixo na tabela.
ALTER TABLE public.city_search_popularity
  ADD CONSTRAINT city_search_popularity_codigo_chk CHECK (codigo_ibge ~ '^[1-5][0-9]{6}$'),
  ADD CONSTRAINT city_search_popularity_month_chk  CHECK (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

-- 3) Índice pro painel -- a PK começa por codigo_ibge, então
-- "WHERE month_key = X ORDER BY search_count DESC" varria a tabela inteira.
CREATE INDEX IF NOT EXISTS city_search_popularity_month_idx
  ON public.city_search_popularity (month_key);

-- 4) get_top_cities_this_month: (a) p_limit negativo/zero causava erro feio
-- do Postgres em vez de comportamento previsível; (b) devolvia search_count
-- exato -- achado MEDIUM do security-reviewer: com poucos clientes ativos,
-- consultar repetidamente revela QUAL cidade um concorrente específico
-- buscou e QUANDO. O frontend nunca exibiu esse número (LeadSearchModal.tsx
-- só renderiza nome+UF) -- removê-lo do retorno não tira nada da UI (já
-- ajustado no frontend antes desta migration).
-- Muda o RETURNS TABLE (menos uma coluna): CREATE OR REPLACE não aceita
-- mudança de tipo de retorno, precisa DROP explícito -- e uma função
-- recriada ganha o default ACL de novo (armadilha da migration 563/564),
-- por isso REVOKE/GRANT são repetidos aqui mesmo já feitos na 609.
DROP FUNCTION IF EXISTS public.get_top_cities_this_month(int);

CREATE FUNCTION public.get_top_cities_this_month(p_limit int DEFAULT 10)
RETURNS TABLE(codigo_ibge text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT codigo_ibge
  FROM public.city_search_popularity
  WHERE month_key = to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')
  ORDER BY search_count DESC, codigo_ibge ASC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50));
$$;

REVOKE ALL ON FUNCTION public.get_top_cities_this_month(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_top_cities_this_month(int) TO authenticated, service_role;

-- 5) Verificação -- falha a migration inteira se algo ficou aberto
-- (padrão já usado na migration 605). Confirma com has_table_privilege/
-- has_function_privilege ao vivo, não confia no texto acima.
DO $$
DECLARE
  r text;
  p text;
BEGIN
  FOREACH r IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
    FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
      IF has_table_privilege(r, 'public.city_search_popularity', p) THEN
        RAISE EXCEPTION '610: % ainda tem % em city_search_popularity', r, p;
      END IF;
    END LOOP;
    IF has_function_privilege(r, 'public.increment_city_search_popularity(text)', 'EXECUTE') THEN
      RAISE EXCEPTION '610: % executa increment_city_search_popularity', r;
    END IF;
    IF r <> 'authenticated' AND has_function_privilege(r, 'public.get_top_cities_this_month(int)', 'EXECUTE') THEN
      RAISE EXCEPTION '610: % executa get_top_cities_this_month', r;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('authenticated', 'public.get_top_cities_this_month(int)', 'EXECUTE') THEN
    RAISE EXCEPTION '610: authenticated perdeu get_top_cities_this_month';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.city_search_popularity', 'INSERT') THEN
    RAISE EXCEPTION '610: service_role perdeu INSERT';
  END IF;
END $$;
