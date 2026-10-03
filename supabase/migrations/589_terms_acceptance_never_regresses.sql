-- Migration 589 — o aceite de termos nunca REGRIDE de versão
--
-- CAUSA RAIZ (incidente de 2026-10-03, logo após publicar TERMS_VERSION '2026-10-accept'): record_terms_acceptance()
-- gravava profiles.terms_version = p_version SEM comparar com a versão já gravada. O frontend de uma ABA ANTIGA (carregada antes do
-- deploy; SPA não recarrega sozinha) tem a constante velha ('2026-09-accept'): quando o perfil passou a '2026-10-accept' (aceite feito em
-- outro lugar), essa aba achou que os termos NÃO estavam aceitos, mostrou o modal bloqueante, e o clique em "Aceitar" gravou a versão
-- ANTIGA por cima da nova. As abas novas então viam '09' ≠ '10' e pediam aceite de novo, o que reabria o modal na aba antiga, e assim por
-- diante — o aviso "reaparecia toda hora, mesmo aceitando", inclusive ao recarregar e ao sair/entrar (Kong: 3 POSTs 200, o do meio com a
-- versão antiga). Reproduzido em dry-run (ROLLBACK) antes desta correção: aceitar a versão antiga com o perfil em '10' devolvia '09'.
--
-- FIX: o histórico (terms_acceptances, append-only) continua registrando TODO clique de aceite, mas o perfil só avança: uma versão
-- mais ANTIGA que a gravada não o altera ("superseded" no log de auditoria). A comparação usa COLLATE "C" (ordem bytewise): em outras
-- collations o hífen é ignorado no 1º nível e '2026-10-accept' poderia ordenar errado. As versões seguem 'AAAA-MM-accept'
-- (lexicograficamente crescentes); os valores de backfill sem '-accept' (ex.: '2026-05') ficam abaixo de qualquer versão real.
-- Também protege, de uma vez, as abas antigas que JÁ estão abertas (a correção é no servidor, não depende de recarregar o site).
--
-- Armadilha do CLAUDE.md ("lógica perdida em CREATE OR REPLACE"): a definição VIVA (pg_get_functiondef, 2026-10-03) foi colada inteira
-- e só o ramo do UPDATE do perfil mudou. Mesma assinatura => CREATE OR REPLACE preserva os GRANTs (conferido no dry-run).

CREATE OR REPLACE FUNCTION public.record_terms_acceptance(p_version text, p_context text DEFAULT 'gate'::text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_user_id uuid DEFAULT NULL::uuid, p_instance_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid;
  v_org_id  uuid;
  v_role    text;
  v_inst_org uuid;
  v_current text;
  v_superseded boolean := false;
BEGIN
  IF p_version IS NULL OR btrim(p_version) = '' THEN
    RAISE EXCEPTION 'terms_version obrigatória' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_context NOT IN ('signup', 'gate', 'invite', 'wa_unrestricted', 'wa_unrestricted_revoked') THEN
    RAISE EXCEPTION 'context inválido: %', p_context USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF current_setting('role', true) = 'service_role' AND p_user_id IS NOT NULL THEN
    v_user_id := p_user_id;
  ELSIF auth.uid() IS NOT NULL THEN
    v_user_id := auth.uid();
  ELSE
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id, role INTO v_org_id, v_role FROM public.profiles WHERE id = v_user_id;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_context IN ('wa_unrestricted', 'wa_unrestricted_revoked') THEN
    IF p_instance_id IS NULL THEN
      RAISE EXCEPTION 'instance_id obrigatório para o context %', p_context USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Só owner/admin pode registrar aceite do Modo Livre' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT org_id INTO v_inst_org FROM public.whatsapp_instances WHERE id = p_instance_id;
    IF v_inst_org IS NULL OR v_inst_org <> v_org_id THEN
      RAISE EXCEPTION 'Instância não encontrada nesta organização' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, ip_address, user_agent, context, instance_id)
  VALUES (v_org_id, v_user_id, p_version, p_ip, p_user_agent, p_context, p_instance_id);

  IF p_context IN ('wa_unrestricted', 'wa_unrestricted_revoked') THEN
    PERFORM public.log_org_event(v_org_id, v_user_id, p_context, p_version, jsonb_build_object('instance_id', p_instance_id));
  ELSE
    -- O perfil só AVANÇA: aceite de versão mais antiga que a já gravada (aba/bundle desatualizado) fica no histórico,
    -- mas não desfaz o aceite da versão atual. Versão igual re-grava accepted_terms_at (comportamento anterior).
    SELECT terms_version INTO v_current FROM public.profiles WHERE id = v_user_id;
    v_superseded := v_current IS NOT NULL AND (p_version COLLATE "C") < (v_current COLLATE "C");

    IF NOT v_superseded THEN
      PERFORM set_config('app.trusted_terms_update', 'true', true);

      UPDATE public.profiles
        SET accepted_terms_at = now(),
            terms_version     = p_version
        WHERE id = v_user_id;

      PERFORM set_config('app.trusted_terms_update', 'false', true);
    END IF;

    PERFORM public.log_org_event(
      v_org_id, v_user_id, 'terms_accepted', p_version,
      jsonb_build_object('context', p_context, 'superseded', v_superseded)
    );
  END IF;
END;
$function$;

NOTIFY pgrst, 'reload schema';
