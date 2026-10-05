-- Migration 601 — record_terms_acceptance valida a versão que o CLIENTE manda e avança o perfil de forma atômica
--
-- (1) VERSÃO FORJADA (achado da revisão independente de 2026-10-05, ANTERIOR à 589 mas só relevante a partir dela). A RPC só exigia
-- "não vazia": qualquer cliente logado podia chamar POST /functions/v1/record-terms-acceptance com {"version":"9999-99-accept"}. A 589
-- (o perfil nunca regride) e isTermsVersionAccepted() (src/shared/lib/termsVersion.ts: aceita versão IGUAL ou MAIS NOVA) transformam isso
-- em passe livre PERMANENTE: o perfil vira '9999-99-accept', toda versão futura dos termos ('2026-11-accept', ...) conta como "já
-- aceita" e o TermsGate nunca mais aparece para essa conta — um cliente de má-fé escapa das regras novas (carência, API, suspensão por
-- abuso...). Agora, nos contextos que mexem no PERFIL ('signup', 'gate', 'invite' — os de Modo Livre usam outro formato,
-- '2026-07-livre', e não tocam no perfil), a versão tem de ser 'AAAA-MM-accept' ou 'AAAA-MM<letra>-accept' (mês real) e o mês não pode
-- passar do PRÓXIMO mês (horário de Brasília): publicar na véspera da virada continua funcionando, e a janela de uma versão forjada cai de
-- "para sempre" para no máximo um mês à frente (o histórico append-only continua registrando o que foi enviado).
--
-- (2) CORRIDA CHECK-THEN-ACT (mesma revisão, LOW). A 589 lia profiles.terms_version e só depois fazia um UPDATE incondicional: dois aceites
-- simultâneos (aba nova com a 10b e aba velha com a 10) liam a versão antiga e quem commitasse por último vencia, podendo regredir o
-- perfil. O UPDATE agora é condicional (WHERE terms_version IS NULL OR p_version >= terms_version, COLLATE "C"): em READ COMMITTED a
-- segunda transação espera o lock da linha e reavalia o WHERE contra o valor já commitado, então a regressão é impossível mesmo sob
-- concorrência. "superseded" passa a ser "0 linhas atualizadas".
--
-- Armadilha do CLAUDE.md ("lógica perdida em CREATE OR REPLACE"): a definição VIVA (pg_get_functiondef, 2026-10-05) é idêntica à da 589 e
-- foi colada inteira; só os trechos acima mudaram. Mesma assinatura => CREATE OR REPLACE preserva os GRANTs (conferido no dry-run com
-- has_function_privilege nas 4 roles antes e depois).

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
  v_rows integer;
  v_superseded boolean := false;
BEGIN
  IF p_version IS NULL OR btrim(p_version) = '' THEN
    RAISE EXCEPTION 'terms_version obrigatória' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_context NOT IN ('signup', 'gate', 'invite', 'wa_unrestricted', 'wa_unrestricted_revoked') THEN
    RAISE EXCEPTION 'context inválido: %', p_context USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Só os contextos que avançam o PERFIL: formato 'AAAA-MM[letra]-accept' com mês real, e teto no mês seguinte (Brasília).
  IF p_context IN ('signup', 'gate', 'invite') THEN
    IF p_version !~ '^[0-9]{4}-(0[1-9]|1[0-2])[a-z]?-accept$' THEN
      RAISE EXCEPTION 'terms_version inválida (esperado AAAA-MM-accept, com uma letra opcional depois do mês)' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF (substr(p_version, 1, 7) COLLATE "C") > (to_char((now() AT TIME ZONE 'America/Sao_Paulo') + interval '1 month', 'YYYY-MM') COLLATE "C") THEN
      RAISE EXCEPTION 'terms_version de um mês futuro não é aceita' USING ERRCODE = 'invalid_parameter_value';
    END IF;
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
    -- O WHERE do UPDATE é a comparação: atômica sob concorrência (a 2ª transação reavalia o WHERE depois do lock da linha).
    PERFORM set_config('app.trusted_terms_update', 'true', true);

    UPDATE public.profiles
      SET accepted_terms_at = now(),
          terms_version     = p_version
      WHERE id = v_user_id
        AND (terms_version IS NULL OR (p_version COLLATE "C") >= (terms_version COLLATE "C"));
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_superseded := (v_rows = 0);

    PERFORM set_config('app.trusted_terms_update', 'false', true);

    PERFORM public.log_org_event(
      v_org_id, v_user_id, 'terms_accepted', p_version,
      jsonb_build_object('context', p_context, 'superseded', v_superseded)
    );
  END IF;
END;
$function$;

NOTIFY pgrst, 'reload schema';
