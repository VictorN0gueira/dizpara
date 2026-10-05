-- ============================================================
-- TERMS ACCEPTANCE — o perfil só AVANÇA (migration 589) — DizPara
--
-- Por que existe: o incidente de 2026-10-03 (modal de termos reaparecendo "toda hora") veio de record_terms_acceptance gravar
-- profiles.terms_version = p_version SEM comparar com a versão já gravada: uma aba com bundle antigo desfazia o aceite novo.
-- Nada testava o lado do SERVIDOR. Este script prova, como `authenticated` (nunca superusuário), que:
--   S1  perfil na versão NOVA + aceite de versão ANTIGA (aba velha)  => perfil NÃO regride; histórico +1; log superseded=true
--   S2  perfil na versão anterior + aceite da nova (2026-10 -> 2026-10b) => perfil AVANÇA
--   S3  perfil NULL + aceite                                           => avança
--   S4  perfil no backfill '2026-05' + aceite                          => avança
--   S5  mesma versão                                                    => regrava accepted_terms_at (comportamento anterior)
--   S6  perfil em mês MAIS NOVO ('2026-11') + aceite de '2026-10b'      => não regride
--   F   versão FORJADA ou mal formada (9999-99, mês 13, sufixo de dia, maiúscula, 2 meses à frente...) => recusada pela migration 601;
--       sem rastro no histórico nem no perfil; o próximo mês e o mês atual com letra seguem aceitos; Modo Livre ignora a regra
--   N1/N2 UPDATE direto de terms_version / accepted_terms_at como `authenticated`, em transação PRÓPRIA e SEM RPC antes => bloqueado
--       PELO TRIGGER (a mensagem é conferida, para não confundir com um 42501 de RLS); N3 = controle positivo (coluna livre edita)
--
-- Ordenação (COLLATE "C"): '2026-10-accept' < '2026-10b-accept' < '2026-11-accept' ('-' ordena antes de qualquer letra).
-- Usa SÓ a conta de teste (org "DizPara Admin") — NUNCA uma conta de cliente. Ajuste o UUID se ela for removida.
-- Tudo dentro de BEGIN ... ROLLBACK (nunca COMMIT). Saída: linhas PASS/FAIL e o resumo no fim.
-- Rodar: psql -At -v ON_ERROR_STOP=1 -f terms_acceptance_monotonic_test.sql   (ou por sql_run.py)
-- ============================================================

BEGIN;

CREATE TEMP TABLE _r (id text, status text, msg text);
CREATE TEMP TABLE _before (n bigint, at_ts timestamptz);

-- ── S1: aba velha tenta gravar versão ANTIGA por cima da nova ───────────────────────────────────────────────────────────────
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = '2026-10b-accept' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
INSERT INTO _before SELECT (SELECT count(*) FROM public.terms_acceptances WHERE user_id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2'),
                           (SELECT accepted_terms_at FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
SELECT public.record_terms_acceptance('2026-10-accept', 'gate', '203.0.113.9', 'terms-test');
RESET ROLE;
INSERT INTO _r SELECT 'S1a', CASE WHEN terms_version = '2026-10b-accept' THEN 'PASS' ELSE 'FAIL' END,
  'perfil na 10b + aceite da 10 (aba velha): perfil=' || terms_version || ' (esperado 2026-10b-accept)'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
INSERT INTO _r SELECT 'S1b', CASE WHEN (SELECT count(*) FROM public.terms_acceptances WHERE user_id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2') = b.n + 1 THEN 'PASS' ELSE 'FAIL' END,
  'o aceite antigo AINDA entra no histórico append-only (+1)' FROM _before b;
INSERT INTO _r SELECT 'S1c', CASE WHEN p.accepted_terms_at = b.at_ts THEN 'PASS' ELSE 'FAIL' END,
  'accepted_terms_at NÃO é regravado pelo aceite antigo' FROM public.profiles p, _before b WHERE p.id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
INSERT INTO _r SELECT 'S1d', CASE WHEN EXISTS (
    SELECT 1 FROM public.org_activity_log WHERE actor_id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2' AND event_type = 'terms_accepted'
       AND created_at >= now() - interval '1 minute' AND (metadata->>'superseded') = 'true') THEN 'PASS' ELSE 'FAIL' END,
  'o log de auditoria marca superseded=true';

-- ── S2: 2026-10 -> 2026-10b avança ──────────────────────────────────────────────────────────────────────────────────────────
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = '2026-10-accept' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
SELECT public.record_terms_acceptance('2026-10b-accept', 'gate', '203.0.113.9', 'terms-test');
RESET ROLE;
INSERT INTO _r SELECT 'S2', CASE WHEN terms_version = '2026-10b-accept' THEN 'PASS' ELSE 'FAIL' END,
  'perfil na 10 + aceite da 10b: perfil=' || terms_version || ' (esperado 2026-10b-accept)'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';

-- ── S3: perfil NULL avança ──────────────────────────────────────────────────────────────────────────────────────────────────
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = NULL WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
SELECT public.record_terms_acceptance('2026-10b-accept', 'gate', '203.0.113.9', 'terms-test');
RESET ROLE;
INSERT INTO _r SELECT 'S3', CASE WHEN terms_version = '2026-10b-accept' THEN 'PASS' ELSE 'FAIL' END,
  'perfil NULL + aceite: perfil=' || coalesce(terms_version, 'NULL') || ' (esperado 2026-10b-accept)'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';

-- ── S4: backfill '2026-05' (migration 093, sem "-accept") avança ────────────────────────────────────────────────────────────
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = '2026-05' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
SELECT public.record_terms_acceptance('2026-10b-accept', 'gate', '203.0.113.9', 'terms-test');
RESET ROLE;
INSERT INTO _r SELECT 'S4', CASE WHEN terms_version = '2026-10b-accept' THEN 'PASS' ELSE 'FAIL' END,
  'perfil no backfill 2026-05 + aceite: perfil=' || terms_version || ' (esperado 2026-10b-accept)'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';

-- ── S5: mesma versão regrava accepted_terms_at ──────────────────────────────────────────────────────────────────────────────
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = '2026-10b-accept', accepted_terms_at = now() - interval '2 days' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
SELECT public.record_terms_acceptance('2026-10b-accept', 'gate', '203.0.113.9', 'terms-test');
RESET ROLE;
INSERT INTO _r SELECT 'S5', CASE WHEN terms_version = '2026-10b-accept' AND accepted_terms_at > now() - interval '1 minute' THEN 'PASS' ELSE 'FAIL' END,
  'mesma versão: perfil=' || terms_version || ' e accepted_terms_at regravado agora'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';

-- ── S6: perfil num mês MAIS NOVO não regride para 2026-10b ──────────────────────────────────────────────────────────────────
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = '2026-11-accept' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
SELECT public.record_terms_acceptance('2026-10b-accept', 'gate', '203.0.113.9', 'terms-test');
RESET ROLE;
INSERT INTO _r SELECT 'S6', CASE WHEN terms_version = '2026-11-accept' THEN 'PASS' ELSE 'FAIL' END,
  'perfil na 2026-11 + aceite da 10b: perfil=' || terms_version || ' (esperado 2026-11-accept)'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';

-- ── F: versão FORJADA / mal formada é recusada (migration 601) ──────────────────────────────────────────────────────────────
-- Estado de partida: perfil na 10b. Nada disso pode mudar o perfil NEM entrar no histórico. O DO roda como `authenticated`, que não
-- escreve na tabela temporária: os resultados voltam por uma GUC própria e são gravados em _r depois do RESET ROLE.
SELECT set_config('app.trusted_terms_update', 'true', true);
UPDATE public.profiles SET terms_version = '2026-10b-accept' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
SELECT set_config('app.trusted_terms_update', 'false', true);
DELETE FROM _before;
INSERT INTO _before SELECT (SELECT count(*) FROM public.terms_acceptances WHERE user_id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2'),
                           (SELECT accepted_terms_at FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
DO $$
DECLARE
  v text;
  acc text := '';
  today_brt date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  rejected text[] := ARRAY[
    '9999-99-accept',       -- o ataque do revisor: mês inexistente
    '9999-12-accept',       -- formato válido, ano absurdo (passaria pela regex; barrado pelo teto)
    '2026-13-accept',       -- mês 13
    '2026-00-accept',       -- mês 0
    '2026-10-05-accept',    -- sufixo de DIA (ordena ANTES da versão sem sufixo)
    '2026-10-accept ',      -- espaço no fim
    '2026-10B-accept',      -- letra MAIÚSCULA
    '2026-10bb-accept',     -- duas letras
    'lixo',
    '2026-10-livre'         -- formato do Modo Livre num contexto de perfil
  ];
BEGIN
  -- mês depois do PRÓXIMO (teto): dinâmico, para o teste valer em qualquer data
  rejected := array_append(rejected, to_char(today_brt + interval '2 months', 'YYYY-MM') || '-accept');
  FOREACH v IN ARRAY rejected LOOP
    BEGIN
      PERFORM public.record_terms_acceptance(v, 'gate', '203.0.113.9', 'terms-test');
      acc := acc || 'F[' || v || ']|FAIL|aceita indevidamente' || E'\n';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM LIKE 'terms_version%' THEN
        acc := acc || 'F[' || v || ']|PASS|recusada: ' || SQLERRM || E'\n';
      ELSE
        acc := acc || 'F[' || v || ']|FAIL|recusada por OUTRO motivo: ' || SQLERRM || E'\n';
      END IF;
    END;
  END LOOP;

  -- o PRÓXIMO mês e o mês atual com letra são aceitos (publicar na véspera da virada tem de funcionar)
  FOREACH v IN ARRAY ARRAY[to_char(today_brt + interval '1 month', 'YYYY-MM') || '-accept',
                           to_char(today_brt, 'YYYY-MM') || 'z-accept'] LOOP
    BEGIN
      PERFORM public.record_terms_acceptance(v, 'gate', '203.0.113.9', 'terms-test');
      acc := acc || 'F[' || v || ']|PASS|aceita (limite legítimo)' || E'\n';
    EXCEPTION WHEN OTHERS THEN
      acc := acc || 'F[' || v || ']|FAIL|recusada indevidamente: ' || SQLERRM || E'\n';
    END;
  END LOOP;

  -- o formato do Modo Livre NÃO é validado como versão de termos (outro contexto, não toca no perfil): o erro tem de ser o da
  -- instância obrigatória, não o da versão
  BEGIN
    PERFORM public.record_terms_acceptance('2026-07-livre', 'wa_unrestricted', '203.0.113.9', 'terms-test');
    acc := acc || 'F[livre]|FAIL|aceito sem instância' || E'\n';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM LIKE 'instance_id obrigatório%' THEN
      acc := acc || 'F[livre]|PASS|contexto de Modo Livre ignora a regra de versão do perfil: ' || SQLERRM || E'\n';
    ELSE
      acc := acc || 'F[livre]|FAIL|erro inesperado: ' || SQLERRM || E'\n';
    END IF;
  END;

  PERFORM set_config('terms_test.f', acc, true);
END
$$;
RESET ROLE;
INSERT INTO _r SELECT split_part(l, '|', 1), split_part(l, '|', 2), split_part(l, '|', 3)
  FROM unnest(string_to_array(trim(both E'\n' from current_setting('terms_test.f')), E'\n')) AS l;
-- As recusadas não mexem no perfil nem no histórico; as 2 aceitas (próximo mês, mês atual com 'z') entram no histórico.
INSERT INTO _r SELECT 'F-hist', CASE WHEN (SELECT count(*) FROM public.terms_acceptances WHERE user_id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2') = b.n + 2 THEN 'PASS' ELSE 'FAIL' END,
  'histórico: só as 2 versões legítimas entraram (+2); as recusadas não deixam rastro' FROM _before b;
INSERT INTO _r SELECT 'F-perfil', CASE WHEN terms_version = to_char((now() AT TIME ZONE 'America/Sao_Paulo')::date + interval '1 month', 'YYYY-MM') || '-accept' THEN 'PASS' ELSE 'FAIL' END,
  'perfil avançou só até a versão legítima mais alta (' || terms_version || '), nunca para a forjada'
  FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';

-- ── Prova de ordenação no próprio banco (COLLATE "C") ───────────────────────────────────────────────────────────────────────
INSERT INTO _r SELECT 'O1', CASE WHEN ('2026-09-accept' COLLATE "C") < ('2026-10-accept' COLLATE "C")
                                AND ('2026-10-accept' COLLATE "C") < ('2026-10b-accept' COLLATE "C")
                                AND ('2026-10b-accept' COLLATE "C") < ('2026-11-accept' COLLATE "C") THEN 'PASS' ELSE 'FAIL' END,
  'ordem 09 < 10 < 10b < 11 em COLLATE "C"';
INSERT INTO _r SELECT 'O2', CASE WHEN ('2026-10-05-accept' COLLATE "C") < ('2026-10-accept' COLLATE "C") THEN 'PASS' ELSE 'FAIL' END,
  'armadilha documentada: sufixo de DIA ordena ANTES da versão sem sufixo (por isso o esquema é de LETRA)';

SELECT id || ' ' || status || ' — ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO transação 1: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS / ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL' FROM _r;

ROLLBACK;

-- ── N1: controle NEGATIVO — transação PRÓPRIA, sem RPC antes ────────────────────────────────────────────────────────────────
-- A RPC liga app.trusted_terms_update com set_config(..., true) (local à TRANSAÇÃO): rodar este UPDATE na mesma transação das
-- chamadas acima, depois da RPC, passaria e daria um falso "falha de segurança" (armadilha documentada no CLAUDE.md).
-- O resultado sai por SELECT (stdout, entra em qualquer captura com -At) e não por RAISE NOTICE (stderr). A exceção só vale como PASS se
-- for a do trigger prevent_profile_sensitive_update (mensagem "...versão de termos não permitida diretamente..."): um 42501 de RLS ou de
-- privilégio de coluna também seria insufficient_privilege e daria um PASS falso. O controle POSITIVO (editar `name`, que é livre)
-- prova que o bloqueio é específico das colunas de termos e não de qualquer UPDATE em profiles.
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
DO $$
DECLARE
  acc text := '';
  original_name text;
BEGIN
  BEGIN
    UPDATE public.profiles SET terms_version = '2099-01-accept' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
    acc := acc || 'N1 FAIL — UPDATE direto de terms_version por authenticated NÃO foi bloqueado (aceite repudiável)' || E'\n';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM LIKE '%versão de termos não permitida diretamente%' THEN
      acc := acc || 'N1 PASS — terms_version bloqueado pelo trigger de proteção do perfil: ' || SQLERRM || E'\n';
    ELSE
      acc := acc || 'N1 FAIL — bloqueado por OUTRO motivo (não é o trigger): ' || SQLERRM || E'\n';
    END IF;
  END;

  BEGIN
    UPDATE public.profiles SET accepted_terms_at = now() - interval '10 years' WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
    acc := acc || 'N2 FAIL — UPDATE direto de accepted_terms_at NÃO foi bloqueado' || E'\n';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM LIKE '%aceite de termos não permitida diretamente%' THEN
      acc := acc || 'N2 PASS — accepted_terms_at bloqueado pelo trigger: ' || SQLERRM || E'\n';
    ELSE
      acc := acc || 'N2 FAIL — bloqueado por OUTRO motivo (não é o trigger): ' || SQLERRM || E'\n';
    END IF;
  END;

  -- Controle positivo: uma coluna livre do próprio perfil continua editável por authenticated.
  SELECT name INTO original_name FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  UPDATE public.profiles SET name = original_name WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  IF FOUND THEN
    acc := acc || 'N3 PASS — controle positivo: UPDATE de uma coluna livre (name) por authenticated funciona' || E'\n';
  ELSE
    acc := acc || 'N3 FAIL — controle positivo: o UPDATE de name não alcançou nenhuma linha (RLS?)' || E'\n';
  END IF;

  PERFORM set_config('terms_test.n', acc, true);
END
$$;
RESET ROLE;
SELECT trim(both E'\n' from current_setting('terms_test.n'));
SELECT 'N estado final do perfil (esperado != 2099-01-accept): ' || terms_version FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
ROLLBACK;
