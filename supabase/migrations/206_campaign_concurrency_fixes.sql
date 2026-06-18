-- =============================================================================
-- Migration 206: Campaign Concurrency Fixes
-- Criado em: 2026-06-16
-- Objetivo: Reserva atômica de cota diária por instância + dedup cross-campanha
-- Blocos:
--   1. Tabela instance_daily_quotas  — reserva de cota atômica
--   2. Tabela lead_instance_contacted — dedup cross-campanha
--   3. RPC claim_campaign_recipients  — 2 novos parâmetros (backward-compatible)
--   4. Cron de limpeza (7 dias de retenção)
-- =============================================================================

-- =============================================================================
-- Bloco 1: Tabela instance_daily_quotas
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.instance_daily_quotas (
  instance_id  uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  quota_date   date NOT NULL,
  reserved     integer NOT NULL DEFAULT 0,
  PRIMARY KEY (instance_id, quota_date)
);

ALTER TABLE public.instance_daily_quotas ENABLE ROW LEVEL SECURITY;

-- service_role tem acesso total; authenticated bloqueado explicitamente
CREATE POLICY "service_role_only" ON public.instance_daily_quotas
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "authenticated_deny" ON public.instance_daily_quotas
  FOR ALL TO authenticated USING (false);

-- =============================================================================
-- Bloco 2: Tabela lead_instance_contacted
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.lead_instance_contacted (
  lead_id      uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  instance_id  uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  contact_date date NOT NULL,
  PRIMARY KEY (lead_id, instance_id, contact_date)
);

ALTER TABLE public.lead_instance_contacted ENABLE ROW LEVEL SECURITY;

-- service_role tem acesso total; authenticated bloqueado explicitamente
CREATE POLICY "service_role_only" ON public.lead_instance_contacted
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "authenticated_deny" ON public.lead_instance_contacted
  FOR ALL TO authenticated USING (false);

CREATE INDEX IF NOT EXISTS idx_lic_instance_date
  ON public.lead_instance_contacted (instance_id, contact_date);

-- =============================================================================
-- Bloco 3: RPC claim_campaign_recipients (atualizada — backward-compatible)
-- Adiciona p_daily_limit e p_today com DEFAULT NULL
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
  v_effective_batch int := p_batch_size;
  v_reserved        integer;
  v_available       integer;
BEGIN
  -- Guard de isolamento de org (service_role tem my_org_id() = NULL → pula)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- Reserva atômica de cota (só quando instance_id + daily_limit + today fornecidos)
  IF p_instance_id IS NOT NULL
     AND p_daily_limit IS NOT NULL
     AND p_today IS NOT NULL
  THEN
    -- Garante linha existente e adquire lock exclusivo de linha (elimina TOCTOU).
    -- INSERT + SELECT FOR UPDATE dentro da mesma transação PL/pgSQL garante que
    -- nenhum outro worker consegue modificar esta linha entre o SELECT e o UPDATE.
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, 0)
    ON CONFLICT (instance_id, quota_date) DO NOTHING;

    SELECT reserved INTO v_reserved
    FROM public.instance_daily_quotas
    WHERE instance_id = p_instance_id
      AND quota_date  = p_today
    FOR UPDATE;

    v_available := GREATEST(0, p_daily_limit - v_reserved);
    IF v_available = 0 THEN
      RETURN;
    END IF;

    v_effective_batch := LEAST(p_batch_size, v_available);

    -- Incremento atômico sob lock já adquirido no SELECT FOR UPDATE acima
    UPDATE public.instance_daily_quotas
    SET reserved = reserved + v_effective_batch
    WHERE instance_id = p_instance_id
      AND quota_date  = p_today;
  END IF;

  -- Reset de orphans
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Claim atômico
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    ORDER BY cr.id
    LIMIT v_effective_batch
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

REVOKE ALL ON FUNCTION public.claim_campaign_recipients(uuid,int,uuid,uuid,integer,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid,int,uuid,uuid,integer,date) TO service_role;

-- =============================================================================
-- Bloco 3b: RPC release_campaign_quota — devolve slots não utilizados
-- Chamada pelo worker após o loop de envio para evitar quota leak:
--   claimed = total reservado via claim_campaign_recipients
--   sent    = envios bem-sucedidos
--   A diferença (claimed - sent) é devolvida para não bloquear envios futuros.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.release_campaign_quota(
  p_instance_id  uuid,
  p_today        date,
  p_slots        integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_slots IS NULL OR p_slots <= 0 THEN
    RETURN;
  END IF;

  UPDATE public.instance_daily_quotas
  SET reserved = GREATEST(0, reserved - p_slots)
  WHERE instance_id = p_instance_id
    AND quota_date  = p_today;
END;
$$;

REVOKE ALL ON FUNCTION public.release_campaign_quota(uuid,date,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_campaign_quota(uuid,date,integer) TO service_role;

-- =============================================================================
-- Bloco 4: Cron de limpeza (retenção 7 dias)
-- =============================================================================

DO $$ BEGIN
  PERFORM cron.unschedule('cleanup-campaign-concurrency-tables');
EXCEPTION WHEN others THEN NULL;
END $$;

SELECT cron.schedule(
  'cleanup-campaign-concurrency-tables',
  '30 3 * * *',
  $$
    DELETE FROM public.instance_daily_quotas
    WHERE quota_date < CURRENT_DATE - INTERVAL '7 days';
    DELETE FROM public.lead_instance_contacted
    WHERE contact_date < CURRENT_DATE - INTERVAL '7 days';
  $$
);
