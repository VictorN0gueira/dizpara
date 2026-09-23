-- ============================================================
-- WHATSAPP OFICIAL (META) + MODO LIVRE — GATE TEST
-- Cobre a migration 529_wa_unrestricted_meta_gate.sql (achado LOW: chip
-- meta_official nunca pode entrar em risk_profile='livre' -- ver comentário
-- completo naquela migration e em CLAUDE.md).
--
-- Diferente de team_security_test.sql, este script é SELF-CONTIDO: cria sua
-- própria org e instâncias efêmeras dentro da transação, sem depender de
-- UUIDs fixos de org de produção. A única dependência externa é 1 linha
-- qualquer de auth.users (só como FK de terms_acceptances.user_id, que é
-- NOT NULL) -- não lê nem expõe nenhum dado desse usuário além do id.
--
-- Rodar manualmente via psql: BEGIN;, colar o script inteiro, conferir a
-- tabela _r2, e SEMPRE finalizar com ROLLBACK; (nunca COMMIT).
-- ============================================================

CREATE TEMP TABLE _r2 (id TEXT, status TEXT, msg TEXT);

DO $$
DECLARE
  v_org        UUID;
  v_user       UUID;
  v_inst_meta  UUID;
  v_inst_evo   UUID;
  v_err        TEXT;
BEGIN
  SELECT id INTO v_user FROM auth.users LIMIT 1;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'nenhum auth.users encontrado -- rode este teste num banco com pelo menos 1 usuário (qualquer um serve, só usado como FK)';
  END IF;

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_wa_gate__', '__test-wa-gate-' || gen_random_uuid()::text, 'business')
  RETURNING id INTO v_org;

  INSERT INTO public.whatsapp_instances (org_id, instance_name, provider, risk_profile)
  VALUES (v_org, 'meta-test', 'meta_official', 'equilibrado')
  RETURNING id INTO v_inst_meta;

  INSERT INTO public.whatsapp_instances (org_id, instance_name, provider, risk_profile, evolution_url, evolution_key)
  VALUES (v_org, 'evo-test', 'evolution', 'equilibrado', 'http://example.invalid', 'fake-key')
  RETURNING id INTO v_inst_evo;

  -- B1: UPDATE risk_profile='livre' num chip meta_official deve falhar
  -- SEMPRE -- mesmo com um aceite de termo válido já registrado pra ele.
  BEGIN
    INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, context, instance_id)
    VALUES (v_org, v_user, public.current_unrestricted_term_version(), 'wa_unrestricted', v_inst_meta);
    UPDATE public.whatsapp_instances SET risk_profile = 'livre' WHERE id = v_inst_meta;
    INSERT INTO _r2 VALUES ('B1', 'FAIL', 'Modo Livre aceito num chip meta_official (deveria ter sido bloqueado -- CRITICO, migration 529 nao aplicada ou nao funcionando)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err LIKE 'Modo Livre não se aplica ao canal oficial da Meta%' THEN
      INSERT INTO _r2 VALUES ('B1', 'PASS', 'bloqueado como esperado: ' || v_err);
    ELSE
      INSERT INTO _r2 VALUES ('B1', 'FAIL', 'bloqueado, mas por motivo inesperado: ' || v_err);
    END IF;
  END;

  -- B2: a mesma tentativa num chip evolution, com aceite válido, deve
  -- continuar funcionando -- a migration 529 não pode ter quebrado o
  -- caminho legítimo que já existia desde a migration 348.
  BEGIN
    INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, context, instance_id)
    VALUES (v_org, v_user, public.current_unrestricted_term_version(), 'wa_unrestricted', v_inst_evo);
    UPDATE public.whatsapp_instances SET risk_profile = 'livre' WHERE id = v_inst_evo;
    INSERT INTO _r2 VALUES ('B2', 'PASS', 'Modo Livre aceito num chip evolution com termo valido, como esperado');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    INSERT INTO _r2 VALUES ('B2', 'FAIL', 'bloqueado indevidamente (regressao na migration 529): ' || v_err);
  END;

  -- B3: sem NENHUM aceite registrado, um chip evolution continua bloqueado
  -- -- garante que a checagem de termo original (migration 348) não foi
  -- perdida na reescrita desta função pela migration 529.
  BEGIN
    UPDATE public.whatsapp_instances SET risk_profile = 'conservador' WHERE id = v_inst_evo;
    UPDATE public.whatsapp_instances SET risk_profile = 'livre' WHERE id = v_inst_evo;
    INSERT INTO _r2 VALUES ('B3', 'FAIL', 'Modo Livre aceito sem aceite de termo registrado (CRITICO -- regressao na migration 348)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err LIKE 'Modo Livre exige aceite registrado%' THEN
      INSERT INTO _r2 VALUES ('B3', 'PASS', 'bloqueado sem aceite, como esperado: ' || v_err);
    ELSE
      INSERT INTO _r2 VALUES ('B3', 'FAIL', 'bloqueado, mas por motivo inesperado: ' || v_err);
    END IF;
  END;
END $$;

SELECT * FROM _r2 ORDER BY id;

-- Lembrete: ROLLBACK; -- nunca COMMIT; este script cria org/instâncias de
-- teste que não devem sobreviver à sessão.
