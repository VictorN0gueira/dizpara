-- Migration 555: limpa regras/agendamentos de follow-up órfãos ao excluir um
-- estágio customizado do pipeline (Fix 4, CRITICAL, review final
-- whole-branch do Plano 3/3, 2026-10-01).
--
-- Achado real: delete_pipeline_stage() (migration 548, JÁ EM PRODUÇÃO desde
-- o Plano 1 desta mesma sessão) nunca limpava pipeline_followup_rules do
-- slug do estágio excluído. A regra órfã ficava is_active=true pra sempre --
-- consumindo a vaga do limite de plano (que é só 1 regra ativa pros planos
-- basico/inicial, ver migration 553) sem NENHUM caminho de autoatendimento
-- pra corrigir (a seção de follow-up só renderiza dentro do editor de um
-- estágio que ainda existe de verdade). Também travaria a exclusão de
-- email_configs/whatsapp_instances conectado via ON DELETE RESTRICT (fix da
-- Task 1 do Plano 3/3, migration 552).
--
-- `CREATE OR REPLACE` sobre a definição VIVA confirmada ao vivo via
-- `pg_get_functiondef('public.delete_pipeline_stage(uuid,text,text)'::regprocedure)`
-- (SSH, 2026-10-01) ANTES de escrever esta migration -- bate byte a byte com
-- o texto da migration 548 (nenhuma migration entre 549 e 554 tocou esta
-- função), então o CASE/corpo colado abaixo é a soma da 548 inteira +
-- só a limpeza nova, nunca só o texto do arquivo mais antigo (lição do
-- CLAUDE.md sobre "CREATE OR REPLACE FUNCTION perde lógica").
--
-- ATENÇÃO (deploy): diferente das migrations 552-554 (Plano 3/3, nunca
-- tocaram produção), delete_pipeline_stage() JÁ EXISTE em produção desde o
-- Plano 1 -- aplicar esta migration de verdade vai fazer um CREATE OR
-- REPLACE sobre a função VIVA, não uma criação do zero.
CREATE OR REPLACE FUNCTION public.delete_pipeline_stage(
  p_org_id UUID,
  p_status TEXT,
  p_reassign_to TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_stage RECORD;
  v_target_kind TEXT;
  v_moved INT;
BEGIN
  -- Achado MEDIUM de revisão (2026-10-01, antes de qualquer deploy): com
  -- p_reassign_to NULL, toda comparação abaixo (`=`, `IN`, `NOT IN`) vira
  -- NULL em vez de true/false (lógica trivalorada do SQL) -- as checagens
  -- explícitas de destino eram silenciosamente PULADAS, não rejeitadas.
  -- Com 0 leads afetados a função concluía "sucesso" sem nunca ter validado
  -- o destino.
  IF p_status IS NULL OR p_reassign_to IS NULL THEN
    RAISE EXCEPTION 'status e destino de realocação são obrigatórios' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
    RAISE EXCEPTION 'não autorizado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_role := public.my_org_role();
  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'apenas admin/owner pode excluir estágios de pipeline' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_status = p_reassign_to THEN
    RAISE EXCEPTION 'o estágio de destino não pode ser o mesmo que está sendo excluído' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Trava a linha do estágio a excluir -- serializa deletes concorrentes.
  SELECT * INTO v_stage FROM public.pipeline_stages
    WHERE org_id = p_org_id AND status = p_status
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'estágio "%" não encontrado', p_status USING ERRCODE = 'no_data_found';
  END IF;

  IF v_stage.is_system THEN
    RAISE EXCEPTION 'estágio de sistema "%" não pode ser excluído', p_status USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_stage.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'estágio "%" já foi excluído', p_status USING ERRCODE = 'no_data_found';
  END IF;

  -- Achado MEDIUM de revisão: a checagem original usava uma lista hardcoded
  -- de status terminais ('qualificado','descartado','vendido'), ignorando a
  -- coluna `kind` que a própria 546 introduziu pra expressar essa semântica
  -- genericamente -- não cobria um estágio CUSTOMIZADO marcado como
  -- kind='ganho'/'perda'. Agora consulta o `kind` real do destino: 'novo'/
  -- 'em_contato' resolvem direto (sempre não-terminais, com ou sem linha
  -- física); qualquer outro precisa existir, estar ativo, e seu `kind` é a
  -- fonte de verdade.
  IF p_reassign_to IN ('novo', 'em_contato') THEN
    v_target_kind := CASE p_reassign_to WHEN 'novo' THEN 'entrada' ELSE 'em_andamento' END;
  ELSE
    SELECT kind INTO v_target_kind FROM public.pipeline_stages
      WHERE org_id = p_org_id AND status = p_reassign_to AND deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'estágio de destino "%" inválido, inativo ou não encontrado', p_reassign_to USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF v_target_kind IN ('ganho', 'perda') THEN
    RAISE EXCEPTION 'não é permitido realocar leads para um estágio terminal (ganho/perda) ao excluir um estágio' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.leads SET status = p_reassign_to
    WHERE org_id = p_org_id AND status = p_status;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  -- Fix 4 (CRITICAL, review final whole-branch, Plano 3/3, migration 555):
  -- desativa qualquer regra de follow-up configurada pro estágio que está
  -- sendo excluído -- sem isso, a regra ficava is_active=true pra sempre,
  -- consumindo a vaga do limite de plano (migration 553) sem nenhum caminho
  -- de autoatendimento pra corrigir (a UI de follow-up só aparece dentro do
  -- editor de um estágio que ainda existe). Mesmo filtro (org_id + status)
  -- que a UI usa pra listar as regras de um estágio (usePipelineFollowupRules).
  UPDATE public.pipeline_followup_rules
    SET is_active = false
    WHERE org_id = p_org_id AND status = p_status AND is_active = true;

  -- Cancela qualquer agendamento PENDENTE vinculado a uma regra que acabou
  -- de ser desativada acima -- sem isso, um agendamento já criado (lead que
  -- entrou no estágio antes da exclusão) continuaria sendo processado pelo
  -- cron (migration 554) mesmo com a regra-mãe desativada e o estágio já
  -- excluído. Filtra por rule_id (não por lead_id/status do lead) porque é
  -- exatamente o mesmo recorte que acabou de ser desativado na UPDATE acima
  -- -- não precisa reconsultar `leads`.
  UPDATE public.pipeline_followup_schedule
    SET status = 'cancelled'
    WHERE status = 'pending'
      AND rule_id IN (
        SELECT id FROM public.pipeline_followup_rules
        WHERE org_id = p_org_id AND status = p_status
      );

  UPDATE public.pipeline_stages SET deleted_at = now()
    WHERE org_id = p_org_id AND status = p_status;

  RETURN jsonb_build_object('success', true, 'leads_reassigned', v_moved);
END;
$$;

-- Nomear as 3 roles explicitamente -- REVOKE sem nomear anon/authenticated é
-- no-op silencioso neste projeto quando EXECUTE veio de ALTER DEFAULT
-- PRIVILEGES (ver CLAUDE.md). Confirmar com has_function_privilege nas 3
-- roles após aplicar.
REVOKE ALL ON FUNCTION public.delete_pipeline_stage(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_pipeline_stage(UUID, TEXT, TEXT) TO authenticated;
