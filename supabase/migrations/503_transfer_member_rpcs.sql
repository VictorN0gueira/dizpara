-- Migration 503 — RPCs de "transferir membro entre orgs".
-- admin_preview_member_transfer: só leitura, calcula o impacto (quantos
-- leads/favoritos/campanhas seriam afetados) e se a transferência está
-- bloqueada, ANTES de executar de verdade -- alimenta a tela de confirmação.
-- admin_transfer_member: atômica (uma função PL/pgSQL só -- Postgres já
-- garante tudo-ou-nada dentro dela, sem precisar de BEGIN/COMMIT manual).
-- Mesmo raciocínio de admin_backfill_snapshot_from_invoices (Bloco A,
-- Inteligência de Receita): mutações relacionadas que precisam ser
-- tudo-ou-nada vivem dentro de uma função de banco, não espalhadas em
-- múltiplas chamadas REST separadas da Edge Function.
--
-- Travas de bloqueio (aplicadas nas duas RPCs, pra prévia e execução nunca
-- divergirem sobre se algo é permitido):
--   'same_org'                       -- já está na org destino
--   'is_owner'                       -- dono não pode ser transferido
--                                        (precisa trocar o papel antes --
--                                        mesmo espírito de update_member_role/
--                                        remove_org_member, migration 245,
--                                        que também nunca mexem no dono)
--   'is_sole_member'                 -- ficaria a org de origem sem ninguém
--   'destination_already_has_owner'  -- só entra em jogo se o papel novo
--                                        escolhido for 'owner' -- evita o
--                                        profiles_one_owner_per_org (migration
--                                        487, índice único parcial) estourar
--                                        um erro 23505 feio lá na frente

-- ─── admin_preview_member_transfer ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_preview_member_transfer(
  p_user_id uuid,
  p_new_org_id uuid,
  p_new_role text
)
RETURNS TABLE(
  current_org_id uuid,
  -- Aspas obrigatórias: current_role é palavra RESERVADA no Postgres
  -- (pg_get_keywords() -> catcode 'R'), igual current_user -- sem as aspas o
  -- parser quebra com "syntax error at or near \"current_role\"" e a migration
  -- inteira falha, ou seja, a função NUNCA chega a existir. Achado no dry-run
  -- da Tarefa 6 (2026-09-16) -- revisão de código não pega isso, só o Postgres
  -- real pega. As aspas NÃO mudam o nome externo da coluna: proargnames
  -- continua exatamente 'current_role', então o JSON devolvido pelo PostgREST
  -- e a interface Preview do TransferMemberDialog.tsx seguem iguais.
  "current_role" text,
  leads_to_unassign integer,
  favorites_to_delete integer,
  campaigns_to_pause integer,
  blocked_reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_current_org_id uuid;
  v_current_role text;
  v_member_count integer;
  v_dest_has_owner boolean;
  v_blocked text := NULL;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.org_id, p.role INTO v_current_org_id, v_current_role
  FROM public.profiles p WHERE p.id = p_user_id;

  IF v_current_org_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não encontrado';
  END IF;

  IF v_current_org_id = p_new_org_id THEN
    v_blocked := 'same_org';
  ELSIF v_current_role = 'owner' THEN
    v_blocked := 'is_owner';
  ELSE
    SELECT COUNT(*) INTO v_member_count FROM public.profiles WHERE org_id = v_current_org_id;
    IF v_member_count <= 1 THEN
      v_blocked := 'is_sole_member';
    ELSIF p_new_role = 'owner' THEN
      SELECT EXISTS(
        SELECT 1 FROM public.profiles WHERE org_id = p_new_org_id AND role = 'owner'
      ) INTO v_dest_has_owner;
      IF v_dest_has_owner THEN
        v_blocked := 'destination_already_has_owner';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT
    v_current_org_id,
    v_current_role,
    (SELECT COUNT(*)::integer FROM public.leads WHERE assigned_to = p_user_id),
    (SELECT COUNT(*)::integer FROM public.lead_favorites WHERE user_id = p_user_id),
    (SELECT COUNT(*)::integer FROM public.campaign_schedules WHERE favorites_user_id = p_user_id AND enabled = true),
    v_blocked;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_preview_member_transfer(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_preview_member_transfer(uuid, uuid, text) TO authenticated;

-- ─── admin_transfer_member ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_transfer_member(
  p_user_id uuid,
  p_new_org_id uuid,
  p_new_role text,
  p_new_permissions jsonb
)
RETURNS TABLE(
  leads_unassigned integer,
  favorites_deleted integer,
  campaigns_paused integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_current_org_id uuid;
  v_current_role text;
  v_user_name text;
  v_member_count integer;
  v_dest_has_owner boolean;
  v_leads_unassigned integer;
  v_favorites_deleted integer;
  v_campaigns_paused integer;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_new_role NOT IN ('owner', 'admin', 'member') THEN
    RAISE EXCEPTION 'Papel inválido: %', p_new_role;
  END IF;

  -- FOR UPDATE trava a linha do perfil durante toda a transação -- serializa
  -- 2 transferências concorrentes do MESMO usuário (mesma disciplina de
  -- FOR UPDATE já documentada no CLAUDE.md pra contagem+limite de plano).
  SELECT p.org_id, p.role, p.name INTO v_current_org_id, v_current_role, v_user_name
  FROM public.profiles p WHERE p.id = p_user_id
  FOR UPDATE;

  IF v_current_org_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não encontrado';
  END IF;

  IF v_current_org_id = p_new_org_id THEN
    RAISE EXCEPTION 'Usuário já pertence a esta organização';
  END IF;

  IF v_current_role = 'owner' THEN
    RAISE EXCEPTION 'Não é possível transferir o dono da organização — troque o papel dele antes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Trava a linha da ORG de origem (não só o perfil sendo movido) --
  -- sem isso, 2 transferências concorrentes dos 2 últimos membros da mesma
  -- org poderiam cada uma ler count=2 e passar a checagem de "único membro",
  -- esvaziando a org sem nenhuma constraint de banco pra pegar isso (mesma
  -- lição do FOR SHARE/FOR UPDATE já documentada no CLAUDE.md deste projeto
  -- -- achado real na revisão de qualidade da Tarefa 2, 2026-09-16).
  PERFORM 1 FROM public.organizations WHERE id = v_current_org_id FOR UPDATE;

  SELECT COUNT(*) INTO v_member_count FROM public.profiles WHERE org_id = v_current_org_id;
  IF v_member_count <= 1 THEN
    RAISE EXCEPTION 'Não é possível transferir o único membro da organização';
  END IF;

  IF p_new_role = 'owner' THEN
    SELECT EXISTS(
      SELECT 1 FROM public.profiles WHERE org_id = p_new_org_id AND role = 'owner'
    ) INTO v_dest_has_owner;
    IF v_dest_has_owner THEN
      RAISE EXCEPTION 'A organização de destino já tem um dono';
    END IF;
  END IF;

  -- 1) Leads atribuídos na org antiga: desatribuir (decisão já validada --
  -- mais simples e sem risco de referência cross-org; a org perde o rastro
  -- de quem estava cuidando, mas isso é aceito).
  UPDATE public.leads SET assigned_to = NULL
  WHERE assigned_to = p_user_id;
  GET DIAGNOSTICS v_leads_unassigned = ROW_COUNT;

  -- 2) Favoritos: por construção, todo favorito dele é de um lead da org
  -- antiga (uma pessoa só pertence a uma org por vez) -- apaga tudo, sem
  -- precisar filtrar por org.
  DELETE FROM public.lead_favorites WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_favorites_deleted = ROW_COUNT;

  -- 3) Campanhas recorrentes que dependiam dos favoritos dele: pausa (não
  -- apaga), pra alguém da org antiga perceber e reconfigurar em vez de
  -- silenciosamente parar de encontrar audiência.
  UPDATE public.campaign_schedules
  SET enabled = false, disabled_reason = 'member_transferred'
  WHERE favorites_user_id = p_user_id AND enabled = true;
  GET DIAGNOSTICS v_campaigns_paused = ROW_COUNT;

  -- 4) O move em si -- mesma linha de profiles, profiles.id = auth.users.id
  -- (1:1), não cria/apaga nada.
  UPDATE public.profiles
  SET org_id = p_new_org_id, role = p_new_role, permissions = p_new_permissions, updated_at = now()
  WHERE id = p_user_id;

  -- 5) Auditoria de atividade nas DUAS orgs -- log_org_event nunca lança
  -- (tem EXCEPTION WHEN OTHERS interna, migration 170), então uma falha
  -- aqui não desfaz a transferência, só fica sem o registro de atividade.
  PERFORM public.log_org_event(
    v_current_org_id, p_user_id, 'member_transferred_out', v_user_name,
    jsonb_build_object('new_org_id', p_new_org_id, 'campaigns_paused', v_campaigns_paused)
  );
  PERFORM public.log_org_event(
    p_new_org_id, p_user_id, 'member_transferred_in', v_user_name,
    jsonb_build_object('previous_org_id', v_current_org_id, 'new_role', p_new_role)
  );

  RETURN QUERY SELECT v_leads_unassigned, v_favorites_deleted, v_campaigns_paused;
END;
$function$;

-- admin_transfer_member MUTA profiles.role/org_id/permissions -- a tabela tem
-- um trigger BEFORE UPDATE (prevent_profile_sensitive_update, migration 357)
-- que só libera essa mutação pra current_setting('role') IN ('service_role',
-- 'postgres', 'supabase_admin'). O único caminho real de chamada é a Edge
-- Function admin-actions via ctx.adminClient (SUPABASE_SERVICE_ROLE_KEY), ou
-- seja 'service_role' -- não existe caminho legítimo com o JWT do usuário
-- (isso é diferente da prévia, só leitura, que continua TO authenticated).
-- Mesmo padrão do precedente admin_backfill_snapshot_from_invoices (migration
-- 497, Bloco A) -- GRANT TO authenticated aqui não teria função nenhuma (bate
-- de frente no trigger e sempre falha) além de confundir quem for ler depois.
REVOKE ALL ON FUNCTION public.admin_transfer_member(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_transfer_member(uuid, uuid, text, jsonb) TO service_role;
