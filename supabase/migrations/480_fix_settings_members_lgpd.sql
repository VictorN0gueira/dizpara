-- Migration 480 — Fase 6 da mega-auditoria "de cabo a rabo" (2026-09-05):
-- Configurações/Membros/Convites/LGPD.
--
-- ── 1) ALTO (bug funcional, não segurança): "Remover membro" está QUEBRADO
--    em produção desde a migration 359 ────────────────────────────────────
--
-- remove_org_member() chama log_org_event(v_org_id, 'member_removed', jsonb)
-- com 3 argumentos, mas a única assinatura real de log_org_event é
-- (uuid, uuid, text, text, jsonb) — 5 argumentos, sem default nos 2
-- primeiros. Reproduzido ao vivo: "function log_org_event(uuid, unknown,
-- jsonb) does not exist". Como a função não tem bloco EXCEPTION, o erro
-- propaga e desfaz TUDO dentro do PERFORM — inclusive o DELETE FROM
-- auth.users que já tinha rodado antes. Ou seja: toda tentativa de remover
-- um membro da equipe falha e reverte, sem exceção, desde que a migration
-- 359 substituiu a versão 245 (que chamava com os 5 argumentos corretos) —
-- perdida numa reescrita que só pretendia endurecer a checagem de role
-- (mesmo padrão "lógica perdida em CREATE OR REPLACE" já documentado no
-- CLAUDE.md pra plan_resource_limit/get_ready_sequence_steps).

CREATE OR REPLACE FUNCTION public.remove_org_member(p_member_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_target_name text;
  v_target_email text;
  v_org_id      uuid;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode remover membros';
  END IF;

  -- Captura dados do alvo ANTES do DELETE
  SELECT p.role, p.name, u.email
  INTO v_target_role, v_target_name, v_target_email
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.id = p_member_id AND p.org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização';
  END IF;

  -- Owner nunca pode ser removido
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O dono da organização não pode ser removido';
  END IF;

  -- Não pode remover a si mesmo
  IF p_member_id = auth.uid() THEN
    RAISE EXCEPTION 'Não é possível remover a si mesmo';
  END IF;

  -- Cancela convites pendentes do email deste membro nesta org
  -- (evita invites órfãos que bloqueariam re-adição futura)
  DELETE FROM public.org_invites
  WHERE org_id = v_org_id
    AND lower(email) = lower(v_target_email)
    AND accepted_at IS NULL;

  -- Remove o usuário auth; CASCADE apaga o profile
  DELETE FROM auth.users WHERE id = p_member_id;

  -- Loga o evento com papel e email capturados antes do DELETE.
  -- Fase 6 da mega-auditoria: restaurados os 5 argumentos reais de
  -- log_org_event (org_id, actor_id, event_type, entity_name, metadata) —
  -- a versão anterior (migration 359) só passava 3, o que nunca existiu
  -- como assinatura válida.
  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_removed',
    v_target_name,
    jsonb_build_object('member_id', p_member_id, 'email', v_target_email, 'role', v_target_role)
  );
END;
$function$;

-- ── 2) ALTO: RLS de org_invites ainda liberava admin gerenciar convites,
--    contradizendo a decisão "só o dono gerencia equipe" já aplicada em
--    invite-member/update_member_role/remove_org_member (owner-only) ──────
--
-- Um admin, batendo direto no PostgREST (bypass da UI e da Edge Function),
-- conseguia inserir convite (sem passar por check_member_limit/dedup/
-- log de auditoria de invite-member) ou cancelar qualquer convite pendente.

DROP POLICY IF EXISTS "org_invites_admin_all" ON public.org_invites;

CREATE POLICY "org_invites_select_owner_admin" ON public.org_invites
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "org_invites_write_owner_only" ON public.org_invites
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() = 'owner');

CREATE POLICY "org_invites_update_owner_only" ON public.org_invites
  FOR UPDATE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() = 'owner')
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() = 'owner');

CREATE POLICY "org_invites_delete_owner_only" ON public.org_invites
  FOR DELETE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() = 'owner');

-- ── 3) CRÍTICO: 3 RPCs de direitos LGPD (erase/object/revoke) executáveis
--    por anon SEM verificar que o chamador pertence à org do lead ─────────
--
-- Só checam que (lead_id, org_id) existem juntos — nunca que auth.uid()
-- pertence a org_id. Aberta pra anon: qualquer pessoa com a anon key
-- pública + um par (lead_id, org_id) conhecido (ex-funcionário, vazamento
-- incidental) anonimiza (irreversível) ou desinscreve qualquer lead de
-- qualquer org, sem autenticação, sem o fluxo de confirmação por e-mail que
-- data-subject-request/index.ts foi desenhado pra exigir, e sem nenhum
-- rastro de auditoria. Único chamador real no repo inteiro é
-- data-subject-request via service_role.

REVOKE ALL ON FUNCTION public.erase_lead_data(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_lead_data(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.object_to_lead_processing(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.object_to_lead_processing(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_lead_consent(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_lead_consent(uuid, uuid) TO service_role;

-- ── 4) BAIXO (higiene, 2 agentes independentes confirmaram ao vivo): grants
--    residuais pra anon em funções que já se protegem internamente mas não
--    deveriam depender só disso ──────────────────────────────────────────

-- PUBLIC nomeado explicitamente: confirmado ao vivo que o próprio PUBLIC (não
-- só anon) tinha EXECUTE aqui — revogar só de anon não bastou, anon herda de
-- PUBLIC por ser membro implícito dele (achado na verificação desta mesma
-- migration, não só teoria — sempre confirmar com has_function_privilege).
REVOKE ALL ON FUNCTION public.record_terms_acceptance(text, text, text, text, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_org_members(uuid) FROM PUBLIC, anon;

-- ── 5) MÉDIO: segredos do Vault ficavam órfãos pra sempre quando a org
--    inteira é apagada ────────────────────────────────────────────────────
--
-- Nenhuma das colunas que referenciam o Vault (email_configs.smtp_vault_id,
-- whatsapp_instances.evolution_vault_id, ai_agent_credentials/
-- http_tool_credentials/mcp_servers.vault_secret_id) tem FK real pra
-- vault.secrets — o ON DELETE CASCADE das tabelas de recurso nunca alcança
-- o segredo em si. Quando o único owner apaga a própria org (único caminho
-- que apaga a org inteira), as senhas SMTP, chaves Evolution/IA/HTTP/MCP
-- ficavam retidas pra sempre em vault.secrets — viola o princípio de
-- minimização/retenção completa esperado numa exclusão real de conta.

CREATE OR REPLACE FUNCTION public.delete_operator_account(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_org_id         UUID;
  v_own_role       TEXT;
  v_is_sole_owner  BOOLEAN;
BEGIN
  -- Só o próprio usuário autenticado pode chamar
  IF p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Não autorizado';
  END IF;

  SELECT org_id, role INTO v_org_id, v_own_role FROM profiles WHERE id = p_user_id;
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  -- A org só é apagada quando o PRÓPRIO usuário que está se excluindo é o
  -- owner — nunca baseado apenas na contagem global de owners da org.
  v_is_sole_owner := FALSE;
  IF v_own_role = 'owner' THEN
    SELECT (COUNT(*) = 1) INTO v_is_sole_owner
      FROM profiles
      WHERE org_id = v_org_id AND role = 'owner';
  END IF;

  IF v_is_sole_owner THEN
    -- Fase 6 da mega-auditoria: apaga os segredos do Vault referenciados
    -- pela org ANTES do DELETE da org — sem FK real, ninguém mais faria isso.
    DELETE FROM vault.secrets WHERE id IN (
      SELECT smtp_vault_id FROM public.email_configs WHERE org_id = v_org_id AND smtp_vault_id IS NOT NULL
      UNION
      SELECT evolution_vault_id FROM public.whatsapp_instances WHERE org_id = v_org_id AND evolution_vault_id IS NOT NULL
      UNION
      SELECT vault_secret_id FROM public.ai_agent_credentials WHERE org_id = v_org_id AND vault_secret_id IS NOT NULL
      UNION
      SELECT vault_secret_id FROM public.http_tool_credentials WHERE org_id = v_org_id AND vault_secret_id IS NOT NULL
      UNION
      SELECT vault_secret_id FROM public.mcp_servers WHERE org_id = v_org_id AND vault_secret_id IS NOT NULL
    );

    -- O próprio owner (único da org) está se excluindo — apaga a org inteira.
    -- ON DELETE CASCADE cuida de todas as tabelas filhas.
    DELETE FROM organizations WHERE id = v_org_id;
  ELSE
    -- Member, admin, ou owner com outro co-owner: remove só este perfil.
    DELETE FROM profiles WHERE id = p_user_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'org_deleted', v_is_sole_owner);
END;
$function$;
