-- ============================================================
-- terms_notices (migration 604) — prova do aviso de mudança dos Termos/Política
--   P1  anon e authenticated NÃO têm nenhum privilégio; service_role tem SELECT/INSERT/UPDATE (o DELETE do service_role vem do
--       default privileges do Supabase e não é testado)
--   R1  RLS ligada (sem política: só service_role/superusuário alcançam)
--   U1  duas reservas ('sending') da mesma pessoa e versão => a segunda dá 23505
--   U2  reserva liberada ('failed') => nova reserva é aceita
--   U3  aviso 'sent' => nova reserva dá 23505
--   U4  falhas repetidas ('failed') são permitidas
--   V1  versão mal formada (sufixo de dia) => check_violation (23514)
--   C1  FK de user_id é ON DELETE CASCADE (a exclusão de conta em cascata continua funcionando)
--   A1  authenticated tentando inserir => 42501
-- Usa SÓ a conta de teste (org "DizPara Admin"). Tudo em BEGIN ... ROLLBACK. Rodar: psql -At -v ON_ERROR_STOP=1 -f terms_notices_test.sql
-- ============================================================
BEGIN;
CREATE TEMP TABLE _r (id text, status text, msg text);

INSERT INTO _r
SELECT 'P1',
  CASE WHEN NOT (has_table_privilege('anon','public.terms_notices','SELECT') OR has_table_privilege('anon','public.terms_notices','INSERT')
              OR has_table_privilege('authenticated','public.terms_notices','SELECT') OR has_table_privilege('authenticated','public.terms_notices','INSERT')
              OR has_table_privilege('authenticated','public.terms_notices','UPDATE') OR has_table_privilege('authenticated','public.terms_notices','DELETE'))
        AND has_table_privilege('service_role','public.terms_notices','SELECT') AND has_table_privilege('service_role','public.terms_notices','INSERT')
        AND has_table_privilege('service_role','public.terms_notices','UPDATE')
       THEN 'PASS' ELSE 'FAIL' END,
  'privilégios por role';

INSERT INTO _r SELECT 'R1', CASE WHEN relrowsecurity THEN 'PASS' ELSE 'FAIL' END, 'RLS ligada' FROM pg_class WHERE oid = 'public.terms_notices'::regclass;

INSERT INTO _r SELECT 'C1', CASE WHEN confdeltype = 'c' THEN 'PASS' ELSE 'FAIL' END, 'FK user_id ON DELETE CASCADE'
FROM pg_constraint WHERE conrelid = 'public.terms_notices'::regclass AND contype = 'f' AND confrelid = 'public.profiles'::regclass;

DO $$
DECLARE
  u constant uuid := '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  v_state text;
  v_a1 text;
BEGIN
  -- U1
  INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
    INSERT INTO _r VALUES ('U1', 'FAIL', 'segunda reserva foi aceita');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _r VALUES ('U1', 'PASS', 'segunda reserva bloqueada (23505)');
  END;
  -- U2: a reserva falha e é liberada; nova reserva entra
  UPDATE public.terms_notices SET status = 'failed', error = 'teste' WHERE user_id = u AND version = '2026-11-accept';
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
    INSERT INTO _r VALUES ('U2', 'PASS', 'reserva liberada aceita nova reserva');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _r VALUES ('U2', 'FAIL', 'nova reserva foi bloqueada depois de failed');
  END;
  -- U3: virou 'sent' => ninguém reserva de novo
  UPDATE public.terms_notices SET status = 'sent', message_id = 'm1' WHERE user_id = u AND version = '2026-11-accept' AND status = 'sending';
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
    INSERT INTO _r VALUES ('U3', 'FAIL', 'reserva aceita com aviso já enviado');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _r VALUES ('U3', 'PASS', 'aviso enviado bloqueia nova reserva');
  END;
  -- U4: falhas repetidas em outra versão
  INSERT INTO public.terms_notices (user_id, version, effective_at, status, error) VALUES (u, '2026-12-accept', now(), 'failed', 'a');
  INSERT INTO public.terms_notices (user_id, version, effective_at, status, error) VALUES (u, '2026-12-accept', now(), 'failed', 'b');
  INSERT INTO _r VALUES ('U4', 'PASS', 'falhas repetidas permitidas');
  -- V1
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-10-05-accept', now(), 'failed');
    INSERT INTO _r VALUES ('V1', 'FAIL', 'versão com sufixo de dia foi aceita');
  EXCEPTION WHEN check_violation THEN
    INSERT INTO _r VALUES ('V1', 'PASS', 'versão mal formada recusada (23514)');
  END;
  -- A1: authenticated não insere. O resultado fica numa variável e só é gravado em _r DEPOIS do RESET ROLE
  -- (a tabela temporária _r é do superusuário: como `authenticated` o INSERT nela daria "permission denied").
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2027-01-accept', now(), 'failed');
    v_a1 := 'FAIL authenticated inseriu';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    v_a1 := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' authenticated: ' || v_state;
  END;
  RESET ROLE;
  INSERT INTO _r VALUES ('A1', split_part(v_a1, ' ', 1), v_a1);
END $$;

SELECT id || ' ' || status || ' — ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS, ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL' FROM _r;
ROLLBACK;
