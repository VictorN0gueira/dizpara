-- 593: segunda camada do PORTAO DE PAGAMENTO (regra do dono, 2026-10-04: "precisa haver o pagamento para ter
-- acesso a tudo dentro do sistema, sem excecao, e com seguranca para ninguem burlar modificando o frontend").
--
-- A migration 592 fechou as escritas pelo PostgREST nas tabelas do schema `public`. A revisao independente
-- (security-reviewer + database-reviewer, 2026-10-04) achou 3 caminhos que ela NAO cobre, todos confirmados ao
-- vivo antes desta migration:
--
--   1) RPCs SECURITY DEFINER rodam como o dono da funcao e ignoram RLS: um usuario sem pagamento chamava
--      `POST /rest/v1/rpc/<funcao>` e escrevia mesmo assim (82 funcoes volateis executaveis por `authenticated`
--      sem nenhuma checagem de pagamento). Abaixo: `assert_org_payment_ok()` injetada na entrada das que
--      ESCREVEM dado/configuracao da org em nome do usuario.
--   2) Uploads no Storage: `storage.objects` e do schema `storage`, e o filtro da 592 era `schemaname='public'`.
--      Org sem pagamento subia arquivo (ate 50 MB) pelos buckets org-scoped.
--   3) Achado de seguranca independente de pagamento: `_diag_recount_wrapper()`,
--      `enqueue_orphan_campaign_media()` e `process_storage_deletion_queue()` eram SECURITY DEFINER e executaveis
--      por `anon`, `authenticated` e PUBLIC (a segunda/terceira usam a service_role key do Vault; a primeira
--      dispara `recount_leads_stored_all()` -- recontagem de TODAS as orgs). Os jobs de cron delas rodam como
--      `postgres` (dono), entao revogar dos demais roles nao os afeta. `update_org_business_context` estava
--      aberta para `anon` (ja recusava por dentro, sem org, mas o REVOKE tem que nomear a role).
--
-- COMO a guarda entra nas RPCs: o DO block le a definicao VIVA (`pg_get_functiondef`) e insere uma linha logo
-- depois do primeiro `BEGIN` do corpo. Nunca cola uma versao antiga da funcao (armadilha "logica perdida em
-- CREATE OR REPLACE" do CLAUDE.md). CREATE OR REPLACE preserva dono e GRANTs. Se qualquer funcao nao tiver o
-- formato esperado, a migration INTEIRA aborta (nada fica pela metade).
--
-- A guarda so vale para chamada de usuario logado (`role` = authenticated, o que o PostgREST define): service_role,
-- cron e psql nao tem org no JWT e nao podem ser barrados por ela (a guarda de Edge Function cobre esses caminhos).
--
-- Ficam ABERTAS de proposito (o inadimplente precisa conseguir): pause_campaign (parar envio e inofensivo),
-- revoke_api_token e delete_api_webhook_endpoint (reduzem superficie), remove_org_member (sair/remover),
-- delete_operator_account e record_terms_acceptance (LGPD/termos), log_export_event, e toda leitura
-- (get_*/list_*/check_*/admin_*, que nao escrevem dado da org).
--
-- REGRA PARA RPC NOVA: toda RPC SECURITY DEFINER que escreve dado da org em nome do usuario precisa chamar
-- `PERFORM public.assert_org_payment_ok();` no inicio. Audite com a query documentada no CLAUDE.md.

-- 1) A guarda. SECURITY DEFINER: quem a chama e outra funcao DEFINER (roda como dono); nao e API publica.
CREATE OR REPLACE FUNCTION public.assert_org_payment_ok()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Chamada de servidor (service_role, cron, psql) nao tem org no JWT: a guarda nao se aplica.
  IF current_setting('role', true) IS DISTINCT FROM 'authenticated' THEN
    RETURN;
  END IF;
  IF NOT public.org_payment_ok() THEN
    -- Prefixo "Você não tem permissão": a tela so mostra mensagem de 42501 que comece assim (apiRpc.ts).
    RAISE EXCEPTION 'Você não tem permissão: a assinatura da organização não está em dia. Regularize em Cobrança.'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_org_payment_ok() FROM PUBLIC, anon, authenticated;

-- 2) Injecao da guarda nas RPCs que escrevem dado/configuracao da org.
DO $inject$
DECLARE
  v_names text[] := ARRAY[
    -- leads, tags, campos, funil
    'bulk_add_tags', 'bulk_remove_tags', 'create_manual_contact', 'purge_leads_bucket', 'purge_selected_leads',
    'radar_accept_opportunity', 'radar_archive_opportunity', 'recalculate_all_lead_scores', 'toggle_lead_favorite',
    'delete_tag', 'rename_tag', 'delete_custom_field_definition', 'delete_pipeline_stage',
    -- campanhas (pause_campaign fica aberta)
    'delete_campaign', 'restart_campaign', 'resume_campaign', 'update_campaign_instance_split',
    -- configuracao da org e equipe (remove_org_member fica aberta)
    'set_system_trigger_paused', 'set_ai_pipeline_tools_enabled', 'update_org_name', 'update_org_business_segment',
    'update_org_business_context', 'update_member_role', 'update_member_permissions',
    -- API publica (revoke_api_token e delete_api_webhook_endpoint ficam abertas)
    'create_api_token', 'create_api_webhook_endpoint', 'update_api_webhook_endpoint', 'ping_api_webhook_endpoint',
    'redeliver_api_webhook', 'rotate_api_webhook_secret'
  ];
  v_guard constant text := E'\n  PERFORM public.assert_org_payment_ok();';
  v_name text;
  r record;
  v_def text;
  v_new text;
  v_hdr int;
  v_found int;
  v_done int := 0;
BEGIN
  FOREACH v_name IN ARRAY v_names LOOP
    v_found := 0;
    FOR r IN
      SELECT p.oid, p.prosrc, l.lanname
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_name
    LOOP
      v_found := v_found + 1;
      IF r.lanname <> 'plpgsql' THEN
        RAISE EXCEPTION 'portao 593: % nao e plpgsql (% ), ajustar a mao', v_name, r.lanname;
      END IF;
      IF r.prosrc LIKE '%assert_org_payment_ok%' THEN
        CONTINUE; -- idempotente: ja tem a guarda
      END IF;

      v_def := pg_get_functiondef(r.oid);
      v_hdr := position('AS $function$' IN v_def);
      IF v_hdr = 0 THEN
        RAISE EXCEPTION 'portao 593: % sem marcador AS $function$', v_name;
      END IF;
      -- Primeira linha so com BEGIN depois do cabecalho = abertura do corpo (o DECLARE nao pode conter uma).
      v_new := substr(v_def, 1, v_hdr)
            || regexp_replace(substr(v_def, v_hdr + 1), E'(\\n[ \\t]*begin[ \\t\\r]*)(\\n)', E'\\1' || v_guard || E'\\2', 'i');
      IF v_new = v_def THEN
        RAISE EXCEPTION 'portao 593: guarda nao injetada em % (BEGIN nao encontrado)', v_name;
      END IF;
      -- Sanidade: sem a linha da guarda, o texto tem que ser IDENTICO ao original.
      IF replace(v_new, v_guard, '') <> v_def THEN
        RAISE EXCEPTION 'portao 593: injecao em % alterou mais que a linha da guarda', v_name;
      END IF;
      EXECUTE v_new;
      v_done := v_done + 1;
    END LOOP;
    IF v_found = 0 THEN
      RAISE EXCEPTION 'portao 593: funcao % nao existe', v_name;
    END IF;
  END LOOP;
  RAISE NOTICE 'portao 593: guarda injetada em % funcoes', v_done;
END
$inject$;

-- 3) Storage: INSERT nos buckets org-scoped so com a org em dia. As policies PERMISSIVE existentes
-- (pasta = my_org_id()) continuam valendo; esta RESTRICTIVE soma (AND). avatars (perfil), blog-media e
-- platform-campaign-media (plataforma) ficam de fora. DELETE segue livre: apagar o proprio arquivo e inofensivo.
DROP POLICY IF EXISTS payment_gate_storage_insert ON storage.objects;
CREATE POLICY payment_gate_storage_insert ON storage.objects
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id NOT IN ('campaign-media', 'knowledge-base-files', 'whatsapp-template-media')
    OR (SELECT public.org_payment_ok())
  );

-- 4) Revokes (nomeando as 3 roles: REVOKE so de PUBLIC e no-op neste projeto). Cron roda como `postgres`.
REVOKE ALL ON FUNCTION public._diag_recount_wrapper() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_orphan_campaign_media() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.process_storage_deletion_queue() FROM PUBLIC, anon, authenticated;
-- update_org_business_context e legitima para `authenticated` (dono da org): so tira o acesso anonimo.
REVOKE ALL ON FUNCTION public.update_org_business_context(text, text, text[], text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_org_business_context(text, text, text[], text, text) TO authenticated, service_role;

-- 5) Verificacao: falha a migration se algo ficou pela metade.
DO $verify$
DECLARE
  v_missing text;
  v_open text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO v_missing
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname = ANY (ARRAY[
      'bulk_add_tags', 'bulk_remove_tags', 'create_manual_contact', 'purge_leads_bucket', 'purge_selected_leads',
      'radar_accept_opportunity', 'radar_archive_opportunity', 'recalculate_all_lead_scores', 'toggle_lead_favorite',
      'delete_tag', 'rename_tag', 'delete_custom_field_definition', 'delete_pipeline_stage',
      'delete_campaign', 'restart_campaign', 'resume_campaign', 'update_campaign_instance_split',
      'set_system_trigger_paused', 'set_ai_pipeline_tools_enabled', 'update_org_name', 'update_org_business_segment',
      'update_org_business_context', 'update_member_role', 'update_member_permissions',
      'create_api_token', 'create_api_webhook_endpoint', 'update_api_webhook_endpoint', 'ping_api_webhook_endpoint',
      'redeliver_api_webhook', 'rotate_api_webhook_secret'])
    AND p.prosrc NOT LIKE '%assert_org_payment_ok%';
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'portao 593 incompleto: sem guarda em %', v_missing;
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_open
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname IN ('_diag_recount_wrapper', 'enqueue_orphan_campaign_media', 'process_storage_deletion_queue',
                      'assert_org_payment_ok')
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
         OR has_function_privilege('public', p.oid, 'EXECUTE'));
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'portao 593: ainda executavel por anon/authenticated/public: %', v_open;
  END IF;
  IF has_function_privilege('anon', 'public.update_org_business_context(text,text,text[],text,text)', 'EXECUTE')
     OR has_function_privilege('public', 'public.update_org_business_context(text,text,text[],text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'portao 593: update_org_business_context ainda aberta para anon/public';
  END IF;
END
$verify$;
