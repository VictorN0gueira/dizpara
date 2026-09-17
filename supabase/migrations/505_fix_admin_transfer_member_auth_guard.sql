-- Migration 505 — corrige admin_transfer_member (migration 503): a guarda
-- `IF NOT is_platform_admin() THEN RAISE EXCEPTION 'Acesso negado' ...`
-- deixava a função 100% inutilizável, negando acesso inclusive pra chamadas
-- legítimas do superadmin.
--
-- is_platform_admin() resolve por padrão via auth.uid(). admin_transfer_member
-- só é (e só pode ser) chamada por supabase/functions/admin-actions/index.ts
-- via ctx.adminClient -- um client Supabase criado em
-- _shared/admin-auth.ts com createClient(SUPABASE_URL, SERVICE_KEY, {...}),
-- ou seja, service_role PURO, sem o JWT do usuário superadmin propagado.
-- Sob esse client, auth.uid() resolve NULL (não há claim `sub`), então
-- is_platform_admin() retorna false incondicionalmente (semântica de 3
-- valores do SQL: `user_id = NULL` nunca é verdadeira) -- a guarda SEMPRE
-- disparava "Acesso negado", inclusive pra chamadas 100% legítimas do
-- superadmin. A própria migration 503 já documentava (comentário no fim do
-- arquivo) que "não existe caminho legítimo com o JWT do usuário" pra esta
-- função, mas esqueceu de remover a guarda que só faz sentido sob esse
-- caminho.
--
-- Precedente idêntico, mesmo dia (2026-09-16): admin_backfill_snapshot_from_invoices
-- (migration 497, Bloco A) teve exatamente este bug -- ver o comentário
-- completo lá, que estabelece o padrão correto: RPCs chamadas
-- EXCLUSIVAMENTE via ctx.adminClient (service_role puro) não devem ter
-- guarda interna is_platform_admin() -- a autorização real já foi garantida
-- em duas camadas antes de chegar aqui: (1) requireAdmin() no Edge
-- Function, que já valida o JWT do usuário e confirma que ele é platform
-- admin ANTES do switch de ações, e (2) o GRANT EXECUTE ... TO service_role
-- (com REVOKE ... FROM PUBLIC, anon, authenticated) que impede qualquer
-- chamada fora desse caminho.
--
-- Achado real na revisão de qualidade da Tarefa 3 do Bloco C (Transferir
-- Membro Entre Orgs), 2026-09-16 -- a RPC ainda não tinha sido exercitada
-- em produção (a UI que a chama ainda não existe, Tarefas 4/5 pendentes),
-- então não houve incidente real, só o bug ficou pego antes de virar um.
--
-- Corpo da função idêntico ao da migration 503, removendo APENAS o bloco
-- de guarda `IF NOT is_platform_admin() ...`. NÃO mexe em
-- admin_preview_member_transfer -- essa RPC É chamada diretamente pelo
-- frontend com o JWT do próprio superadmin (GRANT ... TO authenticated),
-- então is_platform_admin() funciona corretamente ali e a guarda continua.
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

REVOKE ALL ON FUNCTION public.admin_transfer_member(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_transfer_member(uuid, uuid, text, jsonb) TO service_role;
