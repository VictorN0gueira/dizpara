-- Achado 15.9 (Ultimate Code Review): o REVOKE SELECT(smtp_password) da
-- migration 154 nunca teve efeito de verdade. Em Postgres, um GRANT de
-- TABELA (087: "GRANT SELECT ON public.email_configs TO authenticated,
-- anon") libera SELECT em todas as colunas; um REVOKE por coluna só
-- remove o grant específico daquela coluna, sem tocar no grant de tabela
-- mais amplo que já libera o mesmo SELECT. Na prática o valor real nunca
-- vazou porque a 085 zera `smtp_password` em todo INSERT/UPDATE (a senha
-- de verdade vive só no Vault, lida via get_smtp_password() com
-- service_role) — mas o controle em si era decorativo. O GRANT pra `anon`
-- também nunca teve razão de existir: não há nenhuma policy de RLS que
-- libere linha alguma pra esse role nesta tabela.
--
-- FIX: troca o GRANT de tabela por um GRANT explícito de todas as colunas
-- MENOS smtp_password. A lista é construída dinamicamente via
-- information_schema em vez de hardcoded, pra não ficar obsoleta a cada
-- ALTER TABLE futuro em email_configs.

REVOKE SELECT ON TABLE public.email_configs FROM authenticated, anon;

DO $$
DECLARE
  v_cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
    INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'email_configs'
     AND column_name <> 'smtp_password';

  EXECUTE format('GRANT SELECT (%s) ON public.email_configs TO authenticated', v_cols);
END $$;
