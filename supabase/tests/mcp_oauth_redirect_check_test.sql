-- ============================================================
-- mcp_oauth_client_allows_redirect -- cobre a migration 621_mcp_oauth_redirect_check.sql
-- (plano docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md, Task 5 / addendum de
-- segurança da revisão da Task 3).
--
-- SELF-CONTIDO: usa register_mcp_oauth_client (migration 620, sem autenticação) pra criar os
-- próprios clients de teste dentro da transação. Nenhum dado real é lido nem tocado.
--
-- Rodar manualmente via psql: BEGIN;, colar o script inteiro, conferir a tabela _r, e SEMPRE
-- finalizar com ROLLBACK; (nunca COMMIT).
--
-- O que prova:
--   T1   client_id + redirect_uri que batem exatamente -> true
--   T2   client_id existe mas redirect_uri não está na lista -> false
--   T3   client_id inexistente -> false
--   T4   client com MÚLTIPLOS redirect_uris: cada um bate individualmente, um quarto não registrado não bate
--   T5a  correspondência NUNCA por prefixo: redirect_uri registrado + "/extra" no final -> false
--   T5b  correspondência NUNCA por prefixo: host registrado sem o path completo -> false
--   T6   NULL em qualquer argumento -> false (nunca erro)
--   T7   rate limit (30/min por usuário, Minor #1 da revisão de segurança): a 31a chamada na
--        mesma janela devolve false mesmo com um par (client_id, redirect_uri) que bate de verdade
--   G1   grants: authenticated pode executar
--   G2   grants: anon/service_role/PUBLIC não podem executar
-- ============================================================

BEGIN;

CREATE TEMP TABLE _r (check_name text, ok boolean);

-- Reseta o contador global de DCR -- register_mcp_oauth_client (620) tem rate limit de 20/hora por
-- chave fixa 'mcp_oauth_register:global'; outros testes rodados na mesma sessão/transação podem já
-- ter consumido parte do teto (mesmo raciocínio de mcp_oauth_test.sql).
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_register:global';

-- Reseta também o contador de mcp_oauth_client_allows_redirect -- este script nunca simula sessão
-- (sem SET LOCAL ROLE authenticated + request.jwt.claims), então auth.uid() é NULL em TODA chamada
-- daqui pra baixo e todas elas (T1-T7) compartilham a MESMA chave 'mcp_oauth_allows_redirect:anon'
-- (ver coalesce na migration 621). Resetar aqui garante que T1-T6 comecem de uma janela limpa.
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_allows_redirect:anon';

-- -- T1: correspondência exata -> true --------------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
BEGIN
  v_client_id := (public.register_mcp_oauth_client('t1-client', ARRAY['https://t1.example.com/cb']))->>'client_id';

  INSERT INTO _r VALUES ('T1 client_id + redirect_uri que batem exatamente -> true',
    public.mcp_oauth_client_allows_redirect(v_client_id, 'https://t1.example.com/cb'));
END $$;

-- -- T2: client existe, redirect_uri não está na lista -> false --------------------------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
BEGIN
  v_client_id := (public.register_mcp_oauth_client('t2-client', ARRAY['https://t2.example.com/cb']))->>'client_id';

  INSERT INTO _r VALUES ('T2 client existe mas redirect_uri não registrado -> false',
    NOT public.mcp_oauth_client_allows_redirect(v_client_id, 'https://outro-destino.example.com/cb'));
END $$;

-- -- T3: client_id inexistente -> false ----------------------------------------------------------------------------------------------
INSERT INTO _r VALUES ('T3 client_id inexistente -> false',
  NOT public.mcp_oauth_client_allows_redirect('mcp_client_naoexiste00000000000', 'https://qualquer.example.com/cb'));

-- -- T4: client com múltiplos redirect_uris --------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
BEGIN
  v_client_id := (public.register_mcp_oauth_client('t4-client',
    ARRAY['https://t4a.example.com/cb', 'https://t4b.example.com/cb', 'http://localhost:4000/cb']))->>'client_id';

  INSERT INTO _r VALUES ('T4a primeiro redirect_uri registrado bate', public.mcp_oauth_client_allows_redirect(v_client_id, 'https://t4a.example.com/cb'));
  INSERT INTO _r VALUES ('T4b segundo redirect_uri registrado bate', public.mcp_oauth_client_allows_redirect(v_client_id, 'https://t4b.example.com/cb'));
  INSERT INTO _r VALUES ('T4c terceiro redirect_uri registrado (localhost) bate', public.mcp_oauth_client_allows_redirect(v_client_id, 'http://localhost:4000/cb'));
  INSERT INTO _r VALUES ('T4d um quarto, não registrado, não bate',
    NOT public.mcp_oauth_client_allows_redirect(v_client_id, 'https://t4c.example.com/cb'));
END $$;

-- -- T5: correspondência NUNCA por prefixo/substring -----------------------------------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
BEGIN
  v_client_id := (public.register_mcp_oauth_client('t5-client', ARRAY['https://real.com/cb']))->>'client_id';

  INSERT INTO _r VALUES ('T5a redirect_uri registrado + sufixo extra no path -> false (nunca prefixo)',
    NOT public.mcp_oauth_client_allows_redirect(v_client_id, 'https://real.com/cb/evil'));
  INSERT INTO _r VALUES ('T5b host registrado sem o path completo -> false (nunca prefixo)',
    NOT public.mcp_oauth_client_allows_redirect(v_client_id, 'https://real.com'));
END $$;

-- -- T6: NULL em qualquer argumento -> false, nunca erro --------------------------------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
BEGIN
  v_client_id := (public.register_mcp_oauth_client('t6-client', ARRAY['https://t6.example.com/cb']))->>'client_id';

  INSERT INTO _r VALUES ('T6a client_id NULL -> false', NOT public.mcp_oauth_client_allows_redirect(NULL, 'https://t6.example.com/cb'));
  INSERT INTO _r VALUES ('T6b redirect_uri NULL -> false', NOT public.mcp_oauth_client_allows_redirect(v_client_id, NULL));
  INSERT INTO _r VALUES ('T6c os dois NULL -> false', NOT public.mcp_oauth_client_allows_redirect(NULL, NULL));
END $$;

-- -- T7: rate limit (30/min por usuário) -- a 31a chamada na mesma janela devolve false, mesmo com um par que bate de verdade --------------
-- Reseta de novo IMEDIATAMENTE ANTES: T1-T6 acima (12 chamadas) já consumiram parte do teto da
-- MESMA chave 'mcp_oauth_allows_redirect:anon' (auth.uid() é NULL neste script inteiro) -- sem
-- resetar aqui, o número exato de chamadas pra estourar dependeria de quantos testes rodaram antes.
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_allows_redirect:anon';

DO $$
DECLARE
  v_client_id text;
  i           integer;
  v_last      boolean;
BEGIN
  v_client_id := (public.register_mcp_oauth_client('t7-client', ARRAY['https://t7.example.com/cb']))->>'client_id';

  FOR i IN 1..30 LOOP
    PERFORM public.mcp_oauth_client_allows_redirect(v_client_id, 'https://t7.example.com/cb');
  END LOOP;

  -- 31a chamada na mesma janela, com um par que BATE DE VERDADE -> ainda assim false (rate limit
  -- vence antes da correspondência real -- fail-closed por composição, não por exceção).
  v_last := public.mcp_oauth_client_allows_redirect(v_client_id, 'https://t7.example.com/cb');

  INSERT INTO _r VALUES ('T7 31a chamada na mesma janela devolve false mesmo com par válido (rate limit)', NOT v_last);
END $$;

-- Reseta de novo pra não vazar consumo pra fora deste bloco (higiene, caso o arquivo seja colado
-- mais de uma vez na mesma sessão psql antes do ROLLBACK).
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_allows_redirect:anon';

-- -- Grants: só authenticated -----------------------------------------------------------------------------------------------------------
INSERT INTO _r VALUES ('G1 authenticated pode executar mcp_oauth_client_allows_redirect',
  has_function_privilege('authenticated', 'public.mcp_oauth_client_allows_redirect(text,text)', 'EXECUTE'));

INSERT INTO _r VALUES ('G2 anon/service_role/PUBLIC não podem executar mcp_oauth_client_allows_redirect',
  NOT has_function_privilege('anon', 'public.mcp_oauth_client_allows_redirect(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.mcp_oauth_client_allows_redirect(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.mcp_oauth_client_allows_redirect(text,text)', 'EXECUTE'));

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
