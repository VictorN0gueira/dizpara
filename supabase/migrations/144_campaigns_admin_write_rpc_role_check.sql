-- Migration 144: Restringir escrita em campanhas a admin/owner + verificação de papel nas RPCs
--
-- PROBLEMAS CORRIGIDOS:
--
-- 1. campaigns — política "campaigns_isolation" é FOR ALL com apenas org_id check.
--    Um membro (vendedor) pode deletar qualquer campanha da org via REST API.
--    Fix: separar SELECT/INSERT (todos) de UPDATE/DELETE (admin/owner apenas).
--    Nota: INSERT mantido para todos pois vendedores podem criar campanhas por design.
--
-- 2. pause_campaign, resume_campaign, restart_campaign — RPCs SECURITY DEFINER
--    acessíveis a qualquer autenticado da org sem verificação de papel.
--    Um vendedor pode pausar/retomar/reiniciar campanhas que não criou.
--    Fix: adicionar verificação de my_org_role() IN ('owner', 'admin') no início
--    de cada função.
--
-- 3. get_form_limit_for_plan — SECURITY DEFINER sem SET search_path.
--    Fix: ALTER FUNCTION para adicionar search_path = public.

-- ============================================================
-- 1. campaigns — RLS separada por operação
-- ============================================================

DROP POLICY IF EXISTS "campaigns_isolation"        ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_read_org"         ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_insert_org"       ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_update_admin"     ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_delete_admin"     ON public.campaigns;

-- Leitura: todos os membros da org (membros precisam ver as campanhas)
CREATE POLICY "campaigns_read_org" ON public.campaigns
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- Inserção: todos os membros da org (vendedor pode criar campanha por design)
CREATE POLICY "campaigns_insert_org" ON public.campaigns
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.my_org_id());

-- Atualização: apenas admin/owner
CREATE POLICY "campaigns_update_admin" ON public.campaigns
  FOR UPDATE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- Exclusão: apenas admin/owner
CREATE POLICY "campaigns_delete_admin" ON public.campaigns
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );

-- ============================================================
-- 2. pause_campaign — adicionar verificação de papel
-- ============================================================

CREATE OR REPLACE FUNCTION public.pause_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  -- Verificar papel: apenas admin/owner podem pausar campanhas
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem pausar campanhas';
  END IF;

  SELECT status, org_id
  INTO v_status, v_org_id
  FROM public.campaigns
  WHERE id = p_id
    AND org_id = public.my_org_id()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status NOT IN ('enviando', 'agendada') THEN
    RAISE EXCEPTION 'Só é possível pausar campanhas em envio ou agendadas (atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
  SET status       = 'pausada',
      pause_reason = 'user',
      updated_at   = now()
  WHERE id = p_id;

  RETURN 'pausada';
END;
$$;

-- ============================================================
-- 3. resume_campaign — adicionar verificação de papel
-- ============================================================

CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
BEGIN
  -- Verificar papel: apenas admin/owner podem retomar campanhas
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem retomar campanhas';
  END IF;

  SELECT status
  INTO v_status
  FROM public.campaigns
  WHERE id = p_id
    AND org_id = public.my_org_id()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Só é possível retomar campanhas pausadas (atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
  SET status       = 'enviando',
      pause_reason = NULL,
      updated_at   = now()
  WHERE id = p_id;

  RETURN 'enviando';
END;
$$;

-- ============================================================
-- 4. restart_campaign — adicionar verificação de papel
-- ============================================================

CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status    text;
  v_org_id    uuid;
  v_reset_count int;
BEGIN
  -- Verificar papel: apenas admin/owner podem reiniciar campanhas
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem reiniciar campanhas';
  END IF;

  SELECT status, org_id
  INTO v_status, v_org_id
  FROM public.campaigns
  WHERE id = p_id
    AND org_id = public.my_org_id()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status IN ('enviando', 'agendada') THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar (atual: %)', v_status;
  END IF;

  -- Resetar todos os recipients para 'pendente'
  UPDATE public.campaign_recipients
  SET status    = 'pendente',
      sent_at   = NULL,
      error_msg = NULL
  WHERE campaign_id = p_id;

  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Resetar contadores e timestamps da campanha
  UPDATE public.campaigns
  SET status          = 'rascunho',
      pause_reason    = NULL,
      sent_count      = 0,
      failed_count    = 0,
      sent_today      = 0,
      sent_today_date = NULL,
      started_at      = NULL,
      completed_at    = NULL,
      updated_at      = now()
  WHERE id = p_id AND org_id = public.my_org_id();

  RETURN v_reset_count;
END;
$$;

-- Manter permissões (as revogações existentes já cobrem; repetir para garantir)
REVOKE ALL ON FUNCTION public.pause_campaign(uuid)   FROM public, anon;
REVOKE ALL ON FUNCTION public.resume_campaign(uuid)  FROM public, anon;
REVOKE ALL ON FUNCTION public.restart_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pause_campaign(uuid)   TO authenticated;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.restart_campaign(uuid) TO authenticated;

-- ============================================================
-- 5. get_form_limit_for_plan — adicionar search_path
-- ============================================================

ALTER FUNCTION public.get_form_limit_for_plan(TEXT)
  SET search_path = public;
