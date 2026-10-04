-- 592: PORTAO DE PAGAMENTO NO BANCO (regra do dono, 2026-10-04: "precisa haver o pagamento para ter
-- acesso a tudo dentro do sistema, sem excecao, e com seguranca para ninguem burlar modificando o
-- frontend").
--
-- Problema: o bloqueio por inadimplencia vivia so no redirect do AppLayout (isOverdue) e em algumas
-- Edge Functions. Das ~50 tabelas em que um usuario logado tem policy de escrita, NENHUMA checava
-- pagamento: quem chamasse o PostgREST direto com o proprio token (ignorando o frontend) continuava
-- criando e editando campanhas, leads, fluxos, instancias, formularios...
--
-- Solucao: uma policy RESTRICTIVE por comando (INSERT/UPDATE/DELETE) em cada uma dessas tabelas, so
-- para a role `authenticated`, exigindo org_payment_ok(). RESTRICTIVE soma (AND) com as policies que ja
-- existem, entao nada que ja era negado passa a ser permitido. Mesmo padrao e nomes das policies
-- *_permission_* (has_permission) e *_role_* que o projeto ja usa.
--
-- O que NAO muda:
--   * `service_role` ignora RLS: webhooks, crons e Edge Functions internas seguem como estao;
--   * funcoes SECURITY DEFINER (RPCs) rodam como dono e tambem ignoram: a guarda delas e propria;
--   * SELECT: o usuario continua lendo/exportando os proprios dados (LGPD) e vendo a tela de Cobranca.
--
-- Quem passa (check_subscription_active = 'ok'): assinatura active; trialing com assinatura Stripe;
-- past_due DENTRO da carencia. Quem nao passa: past_due com carencia vencida ou nula, unpaid,
-- canceled, paused, canceling, incomplete, org suspensa, org sem assinatura, usuario sem org.
--
-- Excecoes (sem recurso cobravel, ou plataforma):
--   profiles (o usuario edita o proprio perfil), notifications (marcar como lida),
--   blog_posts, platform_campaign_templates, platform_error_log (painel da plataforma).
--
-- REGRA PARA TABELA NOVA: toda tabela nova com policy de escrita para `authenticated` precisa das 3
-- policies payment_gate_*. A verificacao no fim desta migration (e o comando documentado no
-- CLAUDE.md) acha as que faltam.

-- 1) A org do usuario logado esta em dia?
-- SECURITY DEFINER + STABLE: dentro da policy vira InitPlan quando escrita como (SELECT org_payment_ok()),
-- ou seja, avaliada UMA vez por comando e nao por linha. my_org_id() devolve null sem org: nesse caso
-- check_subscription_active devolve 'no_subscription' e o portao fecha (fail-closed).
CREATE OR REPLACE FUNCTION public.org_payment_ok()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(public.check_subscription_active(public.my_org_id()) = 'ok', false);
$$;

-- Nomear as roles: REVOKE so de PUBLIC e no-op neste projeto (default privileges do schema public).
REVOKE ALL ON FUNCTION public.org_payment_ok() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_payment_ok() TO authenticated, service_role;

-- 2) As policies, geradas a partir de pg_policies (cobre as tabelas que existem hoje).
DO $gate$
DECLARE
  t text;
  n int := 0;
  v_exempt text[] := ARRAY['profiles', 'notifications', 'blog_posts', 'platform_campaign_templates', 'platform_error_log'];
BEGIN
  FOR t IN
    SELECT DISTINCT p.tablename
    FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND p.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      AND p.roles && ARRAY['authenticated', 'public']::name[]
      AND p.policyname NOT LIKE 'payment\_gate\_%'
      AND p.tablename <> ALL (v_exempt)
    ORDER BY 1
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS payment_gate_insert ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS payment_gate_update ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS payment_gate_delete ON public.%I', t);
    EXECUTE format('CREATE POLICY payment_gate_insert ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((SELECT public.org_payment_ok()))', t);
    EXECUTE format('CREATE POLICY payment_gate_update ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING ((SELECT public.org_payment_ok())) WITH CHECK ((SELECT public.org_payment_ok()))', t);
    EXECUTE format('CREATE POLICY payment_gate_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING ((SELECT public.org_payment_ok()))', t);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'payment gate: % tabelas protegidas', n;
END
$gate$;

-- 3) Falha a migration se sobrou tabela com escrita de usuario sem o portao (e fora da lista de excecao).
DO $verify$
DECLARE
  v_missing text;
  v_exempt text[] := ARRAY['profiles', 'notifications', 'blog_posts', 'platform_campaign_templates', 'platform_error_log'];
BEGIN
  SELECT string_agg(DISTINCT p.tablename, ', ') INTO v_missing
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND p.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
    AND p.roles && ARRAY['authenticated', 'public']::name[]
    AND p.policyname NOT LIKE 'payment\_gate\_%'
    AND p.tablename <> ALL (v_exempt)
    AND (
      SELECT count(*) FROM pg_policies g
      WHERE g.schemaname = 'public' AND g.tablename = p.tablename AND g.policyname IN ('payment_gate_insert', 'payment_gate_update', 'payment_gate_delete')
    ) <> 3;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'portao de pagamento incompleto em: %', v_missing;
  END IF;
END
$verify$;
