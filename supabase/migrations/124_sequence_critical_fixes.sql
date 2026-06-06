-- Migration 124: Correções críticas para campanhas de sequência multicanal
--
-- Bugs corrigidos:
--   1. get_ready_sequence_steps: step 1 nunca era retornado (JOIN sem predecessor)
--   2. campaign_recipients: constraint UNIQUE(campaign_id, lead_id) impedia
--      o mesmo lead de estar em múltiplos steps da mesma sequência
--   3. Gate de plano: qualquer plano podia criar sequências (deve ser pro/business)

-- ============================================================
-- 1. Corrigir get_ready_sequence_steps — incluir step_order = 1
-- ============================================================
CREATE OR REPLACE FUNCTION get_ready_sequence_steps()
RETURNS TABLE (
  id uuid,
  campaign_id uuid,
  org_id uuid,
  step_order integer,
  channel text,
  delay_condition text
)
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  -- Step 1: sem predecessor; dispara quando campanha entra em 'enviando'
  SELECT
    cs.id,
    cs.campaign_id,
    cs.org_id,
    cs.step_order,
    cs.channel,
    cs.delay_condition
  FROM campaign_steps cs
  WHERE cs.step_order = 1
    AND cs.status = 'pending'
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.status = 'enviando'
    )

  UNION ALL

  -- Steps 2+: aguardam o anterior completar (ou ser pulado) + delay_hours
  SELECT
    cs.id,
    cs.campaign_id,
    cs.org_id,
    cs.step_order,
    cs.channel,
    cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (
    prev_cs.campaign_id = cs.campaign_id
    AND prev_cs.step_order = cs.step_order - 1
  )
  WHERE
    cs.status = 'pending'
    AND prev_cs.status IN ('completed', 'skipped')
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.status = 'enviando'
    );
$$;

REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM anon;
REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM authenticated;
GRANT EXECUTE ON FUNCTION get_ready_sequence_steps() TO service_role;

-- ============================================================
-- 2. Corrigir constraint unique em campaign_recipients
--    Problema: UNIQUE(campaign_id, lead_id) impede o mesmo lead
--    de aparecer em steps 2, 3... da mesma campanha.
--    Solução: constraint separada por step_id (NULL = root / step-específico)
-- ============================================================

-- Dropar constraint antiga se existir
ALTER TABLE public.campaign_recipients
  DROP CONSTRAINT IF EXISTS campaign_recipients_campaign_id_lead_id_key;
DROP INDEX IF EXISTS campaign_recipients_campaign_id_lead_id_key;
DROP INDEX IF EXISTS uq_campaign_recipients_root;
DROP INDEX IF EXISTS uq_campaign_recipients_step;

-- Recipients "raiz" (inscrição na campanha): dedup por (campaign_id, lead_id)
CREATE UNIQUE INDEX uq_campaign_recipients_root
  ON public.campaign_recipients(campaign_id, lead_id)
  WHERE step_id IS NULL;

-- Recipients de steps de sequência: dedup por (campaign_id, lead_id, step_id)
CREATE UNIQUE INDEX uq_campaign_recipients_step
  ON public.campaign_recipients(campaign_id, lead_id, step_id)
  WHERE step_id IS NOT NULL;

-- ============================================================
-- 3. Gate de plano: bloquear sequências para plano inicial
-- ============================================================
CREATE OR REPLACE FUNCTION check_campaign_sequence_plan()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan text;
BEGIN
  IF NEW.campaign_type = 'sequence' THEN
    SELECT plan INTO v_plan
    FROM organizations
    WHERE id = NEW.org_id;

    IF v_plan NOT IN ('pro', 'business') THEN
      RAISE EXCEPTION 'Sequências multicanal requerem plano Pro ou Business (plano atual: %)', v_plan;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_sequence_plan ON public.campaigns;
CREATE TRIGGER enforce_sequence_plan
  BEFORE INSERT OR UPDATE ON public.campaigns
  FOR EACH ROW
  EXECUTE FUNCTION check_campaign_sequence_plan();
