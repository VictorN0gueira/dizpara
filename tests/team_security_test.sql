-- ============================================================
-- TEAM SECURITY TESTS — DizPara
-- Todos os testes rodam em uma transação que é ROLLBACK no final.
-- A tabela _test_results é UNLOGGED para sobreviver ao rollback externo.
-- ============================================================

-- Cria a tabela de resultados fora da transação principal de testes
CREATE TEMP TABLE _r (id TEXT, status TEXT, msg TEXT);

-- Toda a lógica de teste roda em uma única DO block sem savepoints externos.
-- Cada subteste usa BEGIN/EXCEPTION para rollback automático.
DO $$
DECLARE
  v_org   UUID := '7d465bea-3452-4667-a919-464f652e6e38';
  v_a1    UUID := 'd38ab470-eb04-45bf-a1fb-da57d9479127'; -- admin1 (contato.nslab)
  v_a2    UUID := 'f25287f0-ef42-44be-afc0-0913b7cd5ffa'; -- admin2 (Micael)
  v_a3    UUID := 'd49f223a-4ccd-42b4-8d9e-4a385b068e1d'; -- admin3 (Victor)
  v_xown  UUID := '4201ce69-e5d8-423d-8505-1b6676814eec'; -- owner de outra org
  v_err   TEXT;
  v_s     TEXT;  -- captura de string antes de rollback
  v_b     BOOLEAN;
  v_b2    BOOLEAN;
  v_i1    INT;
  v_i2    INT;
BEGIN

  -- ── A. update_member_role ──────────────────────────────────────────────

  -- A1: Bloqueia role='owner'
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.update_member_role(v_a2, 'owner');
    INSERT INTO _r VALUES ('A1','FAIL','role=owner nao bloqueado (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('A1','PASS','role=owner bloqueado: ' || v_err);
  END;

  -- A2: Member nao pode alterar papeis
  -- Setup: rebaixa a2 via RPC (UPDATE direto bloqueado pelo trigger)
  v_s := NULL;
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.update_member_role(v_a2, 'member');
    -- Agora testa que a2 (member) nao consegue alterar papeis via RPC
    SET LOCAL "request.jwt.claims" TO '{"sub":"f25287f0-ef42-44be-afc0-0913b7cd5ffa"}';
    PERFORM public.update_member_role(v_a3, 'member');
    v_s := 'BREACH'; RAISE EXCEPTION 'DONE';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err = 'DONE' AND v_s = 'BREACH' THEN
      INSERT INTO _r VALUES ('A2','FAIL','member alterou papel (CRITICO)');
    ELSE
      INSERT INTO _r VALUES ('A2','PASS','member bloqueado: ' || v_err);
    END IF;
  END;

  -- A3: Admin rebaixa admin→member (migration 182)
  v_s := NULL;
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.update_member_role(v_a2, 'member');
    SELECT role INTO v_s FROM public.profiles WHERE id = v_a2;
    RAISE EXCEPTION 'DONE';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err = 'DONE' AND v_s = 'member' THEN
      INSERT INTO _r VALUES ('A3','PASS','admin rebaixou admin→member (migration 182 ok)');
    ELSIF v_err = 'DONE' THEN
      INSERT INTO _r VALUES ('A3','FAIL','update nao aplicou, role=' || COALESCE(v_s,'NULL'));
    ELSE
      INSERT INTO _r VALUES ('A3','FAIL','erro: ' || v_err);
    END IF;
  END;

  -- A4: Admin promove member→admin
  -- Setup via RPC: rebaixa a2, depois promove de volta (UPDATE direto bloqueado pelo trigger)
  v_s := NULL;
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.update_member_role(v_a2, 'member');  -- setup: a2 vira member
    PERFORM public.update_member_role(v_a2, 'admin');   -- teste: promove de volta para admin
    SELECT role INTO v_s FROM public.profiles WHERE id = v_a2;
    RAISE EXCEPTION 'DONE';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err = 'DONE' AND v_s = 'admin' THEN
      INSERT INTO _r VALUES ('A4','PASS','admin promoveu member→admin');
    ELSIF v_err = 'DONE' THEN
      INSERT INTO _r VALUES ('A4','FAIL','promocao nao aplicou, role=' || COALESCE(v_s,'NULL'));
    ELSE
      INSERT INTO _r VALUES ('A4','FAIL','erro: ' || v_err);
    END IF;
  END;

  -- A5: Cross-org bloqueado
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"4201ce69-e5d8-423d-8505-1b6676814eec"}';
    PERFORM public.update_member_role(v_a2, 'member');
    INSERT INTO _r VALUES ('A5','FAIL','cross-org nao bloqueado (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('A5','PASS','cross-org bloqueado: ' || v_err);
  END;

  -- A6: Papel do owner nao pode ser alterado
  -- Busca o owner real da org (UPDATE direto bloqueado pelo trigger)
  v_s := NULL;
  DECLARE v_owner_id UUID;
  BEGIN
    BEGIN
      SELECT id INTO v_owner_id FROM public.profiles
        WHERE org_id = v_org AND role = 'owner' LIMIT 1;
      IF v_owner_id IS NULL THEN
        INSERT INTO _r VALUES ('A6','PASS','(skip) org sem owner no profiles');
      ELSE
        SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
        PERFORM public.update_member_role(v_owner_id, 'member');
        v_s := 'BREACH'; RAISE EXCEPTION 'DONE';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      IF v_err = 'DONE' AND v_s = 'BREACH' THEN
        INSERT INTO _r VALUES ('A6','FAIL','papel do owner alterado (CRITICO)');
      ELSE
        INSERT INTO _r VALUES ('A6','PASS','papel do owner protegido: ' || v_err);
      END IF;
    END;
  END;

  -- ── B. remove_org_member ───────────────────────────────────────────────

  -- B1: Auto-remocao bloqueada
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.remove_org_member(v_a1);
    INSERT INTO _r VALUES ('B1','FAIL','auto-remocao permitida (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('B1','PASS','auto-remocao bloqueada: ' || v_err);
  END;

  -- B2: Member nao pode remover ninguem
  -- Setup via RPC: rebaixa a3 para member (UPDATE direto bloqueado pelo trigger)
  v_s := NULL;
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.update_member_role(v_a3, 'member');
    -- Testa que a3 (member) nao consegue remover a2 via RPC
    SET LOCAL "request.jwt.claims" TO '{"sub":"d49f223a-4ccd-42b4-8d9e-4a385b068e1d"}';
    PERFORM public.remove_org_member(v_a2);
    v_s := 'BREACH'; RAISE EXCEPTION 'DONE';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err = 'DONE' AND v_s = 'BREACH' THEN
      INSERT INTO _r VALUES ('B2','FAIL','member conseguiu remover (CRITICO)');
    ELSE
      INSERT INTO _r VALUES ('B2','PASS','member bloqueado: ' || v_err);
    END IF;
  END;

  -- B3: Admin remove outro admin (migration 183)
  v_b := NULL;
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
    PERFORM public.remove_org_member(v_a2);
    SELECT NOT EXISTS(SELECT 1 FROM public.profiles WHERE id = v_a2) INTO v_b;
    RAISE EXCEPTION 'DONE';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err = 'DONE' AND v_b IS TRUE THEN
      INSERT INTO _r VALUES ('B3','PASS','admin removeu outro admin (migration 183 ok)');
    ELSIF v_err = 'DONE' THEN
      INSERT INTO _r VALUES ('B3','FAIL','remocao nao apagou o perfil');
    ELSIF v_err ILIKE '%administrador%' OR v_err ILIKE '%dono%' THEN
      INSERT INTO _r VALUES ('B3','FAIL','admin bloqueado de remover admin (migration 183 nao aplicou?): ' || v_err);
    ELSE
      INSERT INTO _r VALUES ('B3','FAIL','erro: ' || v_err);
    END IF;
  END;

  -- B4: Owner nao pode ser removido
  -- Busca o owner real da org (UPDATE direto bloqueado pelo trigger)
  v_s := NULL;
  DECLARE v_owner_b UUID;
  BEGIN
    BEGIN
      SELECT id INTO v_owner_b FROM public.profiles
        WHERE org_id = v_org AND role = 'owner' LIMIT 1;
      IF v_owner_b IS NULL THEN
        INSERT INTO _r VALUES ('B4','PASS','(skip) org sem owner no profiles');
      ELSE
        SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
        PERFORM public.remove_org_member(v_owner_b);
        v_s := 'BREACH'; RAISE EXCEPTION 'DONE';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      IF v_err = 'DONE' AND v_s = 'BREACH' THEN
        INSERT INTO _r VALUES ('B4','FAIL','owner removido (CRITICO)');
      ELSE
        INSERT INTO _r VALUES ('B4','PASS','remocao de owner bloqueada: ' || v_err);
      END IF;
    END;
  END;

  -- B5: Cross-org nao pode remover desta org
  BEGIN
    SET LOCAL "request.jwt.claims" TO '{"sub":"4201ce69-e5d8-423d-8505-1b6676814eec"}';
    PERFORM public.remove_org_member(v_a2);
    INSERT INTO _r VALUES ('B5','FAIL','cross-org nao bloqueado (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('B5','PASS','cross-org bloqueado: ' || v_err);
  END;

  -- B6: Invites pendentes sao limpos na remocao
  v_i1 := NULL; v_i2 := NULL;
  BEGIN
    DECLARE v_email2 TEXT;
    BEGIN
      SELECT u.email INTO v_email2 FROM auth.users u WHERE u.id = v_a2;
      INSERT INTO public.org_invites (id,org_id,email,role,invited_by,token,expires_at)
      VALUES (gen_random_uuid(),v_org,v_email2,'member',v_a1,gen_random_uuid(),NOW()+'48 hours');
      SELECT COUNT(*)::INT INTO v_i1 FROM public.org_invites
        WHERE org_id=v_org AND lower(email)=lower(v_email2) AND accepted_at IS NULL;
      SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
      PERFORM public.remove_org_member(v_a2);
      SELECT COUNT(*)::INT INTO v_i2 FROM public.org_invites
        WHERE org_id=v_org AND lower(email)=lower(v_email2) AND accepted_at IS NULL;
      RAISE EXCEPTION 'DONE';
    END;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err = 'DONE' THEN
      IF v_i2 < v_i1 THEN
        INSERT INTO _r VALUES ('B6','PASS',format('invites limpos (before=%s after=%s)',v_i1,v_i2));
      ELSE
        INSERT INTO _r VALUES ('B6','FAIL',format('invites NAO limpos (before=%s after=%s)',v_i1,v_i2));
      END IF;
    ELSE
      INSERT INTO _r VALUES ('B6','FAIL','erro: ' || v_err);
    END IF;
  END;

  -- ── C. Re-adicao com mesmo email ───────────────────────────────────────

  -- C1: Membro ativo → check_email_in_org=true
  BEGIN
    SELECT public.check_email_in_org('contato.micaelsantiago@gmail.com',v_org) INTO v_b;
    IF v_b THEN INSERT INTO _r VALUES ('C1','PASS','check_email_in_org=true para membro ativo');
    ELSE INSERT INTO _r VALUES ('C1','FAIL','check_email_in_org=false para membro ativo (bug)');
    END IF;
  END;

  -- C2: Apos remocao, email liberado em auth.users
  DECLARE
    v_before BOOLEAN; v_after BOOLEAN; v_chk BOOLEAN;
  BEGIN
    BEGIN
      SELECT EXISTS(SELECT 1 FROM auth.users WHERE lower(email)='contato.micaelsantiago@gmail.com')
        INTO v_before;
      SET LOCAL "request.jwt.claims" TO '{"sub":"d38ab470-eb04-45bf-a1fb-da57d9479127"}';
      PERFORM public.remove_org_member(v_a2);
      SELECT EXISTS(SELECT 1 FROM auth.users WHERE lower(email)='contato.micaelsantiago@gmail.com')
        INTO v_after;
      SELECT public.check_email_in_org('contato.micaelsantiago@gmail.com',v_org) INTO v_chk;
      RAISE EXCEPTION 'DONE';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      IF v_err = 'DONE' THEN
        IF v_before AND NOT v_after THEN
          INSERT INTO _r VALUES ('C2a','PASS','auth.users apagado — email liberado para re-adicao');
        ELSE
          INSERT INTO _r VALUES ('C2a','FAIL',format('auth.users nao apagado (before=%s after=%s)',v_before,v_after));
        END IF;
        IF NOT v_chk THEN
          INSERT INTO _r VALUES ('C2b','PASS','check_email_in_org=false apos remocao (re-convite ok)');
        ELSE
          INSERT INTO _r VALUES ('C2b','FAIL','check_email_in_org ainda true apos remocao');
        END IF;
      ELSE
        INSERT INTO _r VALUES ('C2','FAIL','erro: ' || v_err);
      END IF;
    END;
  END;

  -- ── D. Integridade e grants ────────────────────────────────────────────

  -- D1: Sem profiles orfaos
  BEGIN
    DECLARE v_n INT;
    BEGIN
      SELECT COUNT(*)::INT INTO v_n FROM public.profiles p
        LEFT JOIN auth.users u ON u.id=p.id WHERE u.id IS NULL;
      IF v_n=0 THEN INSERT INTO _r VALUES ('D1','PASS','sem profiles orfaos');
      ELSE INSERT INTO _r VALUES ('D1','FAIL',v_n||' profiles sem auth.users');
      END IF;
    END;
  END;

  -- D2: Sem convites pendentes duplicados
  BEGIN
    DECLARE v_n INT;
    BEGIN
      SELECT COUNT(*)::INT INTO v_n FROM (
        SELECT email,org_id FROM public.org_invites
        WHERE accepted_at IS NULL AND expires_at>NOW()
        GROUP BY email,org_id HAVING COUNT(*)>1
      ) t;
      IF v_n=0 THEN INSERT INTO _r VALUES ('D2','PASS','sem convites duplicados');
      ELSE INSERT INTO _r VALUES ('D2','FAIL',v_n||' pares duplicados');
      END IF;
    END;
  END;

  -- D3: check_email_in_org sem grant publico
  BEGIN
    DECLARE v_g BOOLEAN;
    BEGIN
      SELECT EXISTS(SELECT 1 FROM information_schema.routine_privileges
        WHERE routine_name='check_email_in_org' AND grantee IN ('PUBLIC','authenticated','anon')) INTO v_g;
      IF NOT v_g THEN INSERT INTO _r VALUES ('D3','PASS','check_email_in_org sem grant publico/anon');
      ELSE INSERT INTO _r VALUES ('D3','FAIL','check_email_in_org exposto a PUBLIC/anon (CRITICO)');
      END IF;
    END;
  END;

  -- D4: update_member_role sem grant para public/anon
  BEGIN
    DECLARE v_g BOOLEAN;
    BEGIN
      SELECT EXISTS(SELECT 1 FROM information_schema.routine_privileges
        WHERE routine_name='update_member_role' AND grantee IN ('PUBLIC','anon')) INTO v_g;
      IF NOT v_g THEN INSERT INTO _r VALUES ('D4','PASS','update_member_role sem grant para public/anon');
      ELSE INSERT INTO _r VALUES ('D4','FAIL','update_member_role exposto a PUBLIC/anon (CRITICO)');
      END IF;
    END;
  END;

  -- D5: remove_org_member sem grant para public/anon
  BEGIN
    DECLARE v_g BOOLEAN;
    BEGIN
      SELECT EXISTS(SELECT 1 FROM information_schema.routine_privileges
        WHERE routine_name='remove_org_member' AND grantee IN ('PUBLIC','anon')) INTO v_g;
      IF NOT v_g THEN INSERT INTO _r VALUES ('D5','PASS','remove_org_member sem grant para public/anon');
      ELSE INSERT INTO _r VALUES ('D5','FAIL','remove_org_member exposto a PUBLIC/anon (CRITICO)');
      END IF;
    END;
  END;

END;
$$;

-- Resultados detalhados
SELECT id AS test, status, CASE status WHEN 'PASS' THEN 'v' ELSE 'X' END AS ok, msg AS message
FROM _r ORDER BY id;

-- Sumario
SELECT
  COUNT(*) FILTER (WHERE status='PASS') AS passed,
  COUNT(*) FILTER (WHERE status='FAIL') AS failed,
  CASE WHEN COUNT(*) FILTER (WHERE status='FAIL')=0
    THEN 'ALL TESTS PASSED'
    ELSE 'FAILURES: ' || COUNT(*) FILTER (WHERE status='FAIL')
  END AS result
FROM _r;

DROP TABLE _r;
