-- Migration 548: RPC de exclusão de estágio customizado com realocação
--
-- Soft-delete (deleted_at) em vez de DELETE físico: preserva label/cor para
-- histórico (ex.: condição de automação antiga apontando pro slug morto vira
-- condição morta, nunca um erro) e evita qualquer corrida onde um UPDATE
-- concorrente de leads.status apontasse pra uma linha já removida -- com
-- soft-delete, a validação da migration 547 (deleted_at IS NULL) rejeita
-- esse caso de forma barulhenta em vez de deixar um lead silenciosamente
-- órfão.
--
-- Transacional: toda a função roda numa única transação implícita de RPC;
-- FOR UPDATE na linha do estágio serializa deletes concorrentes do mesmo
-- estágio (mesmo padrão de proteção documentado no CLAUDE.md para
-- "contar registros e comparar com limite" -- aqui não é contagem, mas o
-- princípio de travar a linha antes de decidir é o mesmo).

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
