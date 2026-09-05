-- Migration 485 — Fase 11 (final) da mega-auditoria "de cabo a rabo" (2026-09-05):
-- fechamento da trilha de RPC-grants. Varredura final cruzando as ~483
-- migrations anteriores contra o padrão sistêmico documentado no CLAUDE.md
-- (REVOKE ... FROM PUBLIC sozinho é no-op, porque ALTER DEFAULT PRIVILEGES
-- concede EXECUTE direto pra anon/authenticated). 17 funções vivas ainda
-- tinham grant residual pra anon confirmado AO VIVO via has_function_privilege
-- antes desta migration (todas retornavam 't' pra anon).
--
-- ── CRÍTICO (5) — achados com risco real, 2 com bug de lógica próprio (não
--    só grant): condições `IF x <> 'owner'`/`IF p_org_id <> my_org_id()`
--    avaliam NULL (não TRUE) quando o lado esquerdo/direito é NULL — pra um
--    chamador anon, isso faz o guard "falhar aberto" em vez de bloquear.
--    Confirmado ao vivo: anon tinha EXECUTE nas 5 antes desta migration.

-- 1) update_member_permissions: qualquer chamador anônimo podia alterar
--    permissões de QUALQUER membro de QUALQUER org (escalonamento de
--    privilégio real, confirmado explorável). Bug de lógica + grant juntos.
CREATE OR REPLACE FUNCTION public.update_member_permissions(p_member_id uuid, p_permissions jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_role text;
  v_caller_org  uuid;
  v_member_org  uuid;
  v_member_role text;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_caller_org
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role IS NULL OR v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode alterar permissões'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id, role INTO v_member_org, v_member_role
  FROM public.profiles WHERE id = p_member_id;

  IF v_member_org IS NULL OR v_caller_org IS NULL OR v_member_org <> v_caller_org THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_member_role = 'owner' THEN
    RAISE EXCEPTION 'Não é possível alterar permissões do dono da organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.profiles
  SET permissions = p_permissions, updated_at = now()
  WHERE id = p_member_id;
END;
$$;
REVOKE ALL ON FUNCTION public.update_member_permissions(uuid, jsonb) FROM PUBLIC, anon;

-- 2) cleanup_old_data: deleta em massa dados de TODAS as orgs, sem checagem
--    de chamador nenhuma. Só chamada via pg_cron (role postgres, bypassa
--    ACL) — nenhum grant substituto necessário.
REVOKE ALL ON FUNCTION public.cleanup_old_data() FROM PUBLIC, anon, authenticated;

-- 3) anonymize_inactive_leads: força anonimização LGPD em massa cross-org.
--    Só pg_cron (role postgres) — nenhum grant substituto necessário.
REVOKE ALL ON FUNCTION public.anonymize_inactive_leads() FROM PUBLIC, anon, authenticated;

-- 4) get_due_campaign_batches_fair: oráculo cross-org (revela campanhas
--    de todas as orgs). Só chamada por auto-resume-campaigns via
--    service_role.
REVOKE ALL ON FUNCTION public.get_due_campaign_batches_fair(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_due_campaign_batches_fair(int) TO service_role;

-- 5) increment_campaign_total_recipients: guard interno falha aberto pra
--    chamador anon (current_setting('role')<>'service_role' AND
--    p_org_id<>my_org_id() avalia NULL quando my_org_id() é NULL). Só
--    chamada por advance-sequence via service_role — grant fecha o
--    vetor por completo (o branch problemático nunca é alcançável por
--    quem só tem acesso via service_role).
REVOKE ALL ON FUNCTION public.increment_campaign_total_recipients(uuid, uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_campaign_total_recipients(uuid, uuid, int) TO service_role;

-- ── MÉDIO/BAIXO (12) — já derivam escopo de my_org_id()/auth.uid()
--    internamente (fecham em NULL corretamente, ao contrário dos 5 acima),
--    grant residual pra anon era só falta de disciplina, não vazamento de
--    dado ativo. Todas chamadas direto do frontend com JWT do usuário
--    (confirmado via grep em src/) — mantêm EXECUTE pra authenticated.

-- my_org_id(): raiz simbólica do padrão — migration 017 revogou só de
-- anon, nunca de PUBLIC (o espelho do bug documentado no CLAUDE.md;
-- confirmado ao vivo que PUBLIC também detinha o grant).
REVOKE ALL ON FUNCTION public.my_org_id() FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION public.get_org_activity_log(int, int, text[], uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_system_trigger_paused(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_campaign_instance_split(uuid, jsonb, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.campaign_benchmark(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.campaign_interactive_summary(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.campaign_button_breakdown(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.campaign_error_breakdown(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.channel_best_send_hour(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_leads_contacted_today(uuid[], uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_asn_connectivity_status() FROM PUBLIC, anon;

-- notify_upcoming_cleanup: só pg_cron (role postgres) — nenhum grant
-- substituto necessário, ao contrário das outras 11 deste bloco.
REVOKE ALL ON FUNCTION public.notify_upcoming_cleanup() FROM PUBLIC, anon, authenticated;
