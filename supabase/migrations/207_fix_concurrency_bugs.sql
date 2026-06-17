-- =============================================================================
-- Migration 207: Correções de bugs de concorrência
-- Criado em: 2026-06-16
-- Corrige bugs introduzidos na migration 206:
--   FIX 1 — claim_campaign_recipients: quota verdadeiramente atômica
--            (206 usava INSERT no-op + UPDATE separado → race condition)
--   FIX 2 — RLS sem policies: REVOKE de authenticated/anon + COMMENT documentando
--            que tabelas são service_role-only por design
--   FIX 3 — Índice por contact_date para DELETE do cron ser eficiente
--   FIX 4 — GRANTS re-aplicados para nova assinatura da função
-- =============================================================================

BEGIN;

-- =============================================================================
-- FIX 1: claim_campaign_recipients — quota verdadeiramente atômica
-- Problema: a 206 fazia INSERT ... DO UPDATE SET reserved = reserved + 0 (no-op
-- para apenas travar a linha) e depois um UPDATE separado; entre os dois
-- statements outro worker podia reservar a mesma cota → race condition.
-- Solução: INSERT...ON CONFLICT DO UPDATE com WHERE guard, tudo em um único
-- statement atômico. Se WHERE falha (limite já atingido), RETURNING devolve NULL
-- e a função retorna imediatamente sem claims.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   int,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL,
  p_daily_limit  integer DEFAULT NULL,
  p_today        date    DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reserved integer;
BEGIN
  -- Guard de isolamento de org (service_role tem my_org_id() = NULL → pula)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- Reserva atômica de cota em um único statement.
  -- O WHERE guard garante que só incrementa se ainda há espaço.
  -- Se outro worker já preencheu a cota, o WHERE falha, RETURNING não retorna
  -- nenhuma linha e v_reserved fica NULL → retornamos sem claims.
  IF p_instance_id IS NOT NULL AND p_daily_limit IS NOT NULL AND p_today IS NOT NULL THEN
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, p_batch_size)
    ON CONFLICT (instance_id, quota_date) DO UPDATE
      SET reserved = public.instance_daily_quotas.reserved + p_batch_size
    WHERE public.instance_daily_quotas.reserved < p_daily_limit
    RETURNING reserved INTO v_reserved;

    -- v_reserved IS NULL significa que o WHERE falhou: limite diário atingido
    IF v_reserved IS NULL THEN
      RETURN;
    END IF;
  END IF;

  -- Reset de orphans (processando > 10min → pendente)
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Claim atômico com SKIP LOCKED
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    ORDER BY cr.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;

-- =============================================================================
-- FIX 2: RLS sem policies — REVOKE de authenticated/anon + documentação
-- Problema: tabelas com RLS ativo e sem nenhuma policy bloqueiam silenciosamente
-- qualquer role que não seja service_role. Roles authenticated/anon nunca devem
-- acessar essas tabelas diretamente; service_role bypassa RLS por design.
-- Tornamos essa intenção explícita via REVOKE + COMMENT.
-- =============================================================================

REVOKE ALL ON TABLE public.instance_daily_quotas FROM authenticated, anon;
REVOKE ALL ON TABLE public.lead_instance_contacted FROM authenticated, anon;

GRANT ALL ON TABLE public.instance_daily_quotas TO service_role;
GRANT ALL ON TABLE public.lead_instance_contacted TO service_role;

COMMENT ON TABLE public.instance_daily_quotas IS
  'Acesso exclusivo via service_role (Edge Functions). '
  'RLS ativo sem policies = bloqueio total para authenticated/anon por design. '
  'service_role bypassa RLS — não adicionar policies sem revisar o modelo de segurança.';

COMMENT ON TABLE public.lead_instance_contacted IS
  'Acesso exclusivo via service_role (Edge Functions). '
  'RLS ativo sem policies = bloqueio total para authenticated/anon por design. '
  'service_role bypassa RLS — não adicionar policies sem revisar o modelo de segurança.';

-- =============================================================================
-- FIX 3: Índice por contact_date para que o DELETE do cron não faça seq scan
-- O cron de cleanup (migration 206) deleta por contact_date mas o único índice
-- existente é (instance_id, contact_date). Adicionar índice por contact_date
-- isolado torna o DELETE O(log n) independente de instance_id.
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_lic_contact_date
  ON public.lead_instance_contacted (contact_date);

-- =============================================================================
-- FIX 4: Garantir GRANTS corretos para a nova versão da função
-- REVOKE de PUBLIC/anon/authenticated; GRANT apenas para service_role
-- =============================================================================

REVOKE EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid, uuid, integer, date)
  FROM anon, authenticated, PUBLIC;

GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid, uuid, integer, date)
  TO service_role;

COMMIT;
