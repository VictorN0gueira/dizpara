BEGIN;

-- Migration 201: Security hardening — Multi-Connection Campaign Split
-- Corrige 4 achados de auditoria de segurança (2026-06-15):
--
-- 1. claim_campaign_recipients(uuid,int,uuid,uuid) sem REVOKE/GRANT [CRÍTICO]
-- 2. claim_campaign_recipients sem guard my_org_id() [MÉDIO]
-- 3. validate_instance_configs_sum sem guard my_org_id() [MÉDIO]
-- 4. RLS WITH CHECK em campaign_instance_configs não valida ownership de instance_id [ALTO]

-- ─── 1. REVOKE/GRANT para a nova assinatura de claim (4 parâmetros) ──────────
-- A migration 199 criou claim_campaign_recipients(uuid,int,uuid,uuid) mas não fez
-- REVOKE/GRANT para esta assinatura. PostgreSQL concede EXECUTE a PUBLIC por padrão.

REVOKE EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid, uuid)
  FROM anon, authenticated, public;

GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid, uuid)
  TO service_role;

-- A migration 123 criou claim_campaign_recipients(uuid,int,uuid) (3 parâmetros).
-- Em PG, overloads distintos têm REVOKE/GRANT separados — garantir que ambos estejam protegidos.
REVOKE EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid)
  FROM anon, authenticated, public;

GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid)
  TO service_role;

-- ─── 2+3. Recriar funções com guard de ownership ──────────────────────────────
-- claim_campaign_recipients: defesa-em-profundidade — guard impede DoS de campanha
-- alheia caso o REVOKE seja revertido por alguma migration futura.

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id uuid,
  p_batch_size  int,
  p_step_id     uuid DEFAULT NULL,
  p_instance_id uuid DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Guard: verificar que a campanha pertence à org do caller (ou é chamada via service_role)
  -- my_org_id() retorna NULL para service_role — neste caso, pular o check.
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM campaigns WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND (p_step_id IS NULL OR step_id = p_step_id)
    AND claimed_at < NOW() - INTERVAL '10 minutes';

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

-- validate_instance_configs_sum: guard previne disclosure de metadados de outra org
-- via mensagem de EXCEPTION ('Atual: 80% (3 instâncias)').

CREATE OR REPLACE FUNCTION public.validate_instance_configs_sum(
  p_campaign_id uuid,
  p_step_id     uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sum   integer;
  v_count integer;
BEGIN
  -- Guard: verificar que a campanha pertence à org do caller (ou é chamada via service_role)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM campaigns WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  SELECT COUNT(*), COALESCE(SUM(split_pct), 0)
  INTO v_count, v_sum
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  IF v_count = 0 THEN
    RETURN true;
  END IF;

  IF v_sum != 100 THEN
    RAISE EXCEPTION 'A soma dos percentuais deve ser 100%%. Atual: %%%  (% instâncias)',
      v_sum, v_count;
  END IF;

  RETURN true;
END;
$$;

-- ─── 4. Atualizar RLS de campaign_instance_configs: validar ownership de instance_id ──
-- O WITH CHECK anterior só verificava que campaign_id pertencia à org.
-- Um atacante poderia enviar um instance_id de outra org no INSERT.
-- O novo WITH CHECK exige que AMBOS campaign_id E instance_id pertençam à org.

DROP POLICY IF EXISTS "org members can manage instance configs" ON public.campaign_instance_configs;

CREATE POLICY "org members can manage instance configs"
  ON public.campaign_instance_configs
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_instance_configs.campaign_id
        AND c.org_id = public.my_org_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_instance_configs.campaign_id
        AND c.org_id = public.my_org_id()
    )
    AND EXISTS (
      SELECT 1 FROM public.whatsapp_instances wi
      WHERE wi.id = campaign_instance_configs.instance_id
        AND wi.org_id = public.my_org_id()
    )
  );

COMMIT;
