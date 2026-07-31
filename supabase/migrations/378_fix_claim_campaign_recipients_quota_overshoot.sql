-- ─────────────────────────────────────────────────────────────────────────────
-- 378: claim_campaign_recipients — corrige overshoot da reserva diaria
--
-- CONTEXTO (Ultimate Code Review, achado 7.3 — ALTO):
--   A parte principal deste achado ("reserved nunca é devolvido, trava a
--   campanha em stall silencioso") já foi corrigida em ciclo anterior (ver
--   comentários "achado 1.6 do plano" em supabase/functions/send-whatsapp/
--   index.ts — release_campaign_quota é chamado em todo ponto de saída sem
--   envio: sem recipients, tudo filtrado por dedup, erro/pausa, e no fim do
--   loop com o saldo não-enviado).
--
--   O que sobrava: `WHERE reserved < p_daily_limit` checa o valor ANTES do
--   incremento (semântica de UPDATE — a WHERE vê a linha antiga). Com
--   reserved=95/limite=100 e batch_size=10, a condição passa (95 < 100) e o
--   UPDATE grava reserved=105 — 5 acima do limite diário. Quanto maior o
--   batch_size, maior o overshoot possível.
--
-- FIX: compara reserved + p_batch_size contra o limite, não só reserved.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   integer,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL,
  p_daily_limit  integer DEFAULT NULL,
  p_today        date    DEFAULT NULL
)
RETURNS TABLE (id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reserved integer;
BEGIN
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns c
    WHERE c.id = p_campaign_id AND c.org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha nao encontrada ou sem permissao';
  END IF;

  IF p_instance_id IS NOT NULL AND p_daily_limit IS NOT NULL AND p_today IS NOT NULL THEN
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, p_batch_size)
    ON CONFLICT (instance_id, quota_date) DO UPDATE
      SET reserved = public.instance_daily_quotas.reserved + p_batch_size
    -- Fix 7.3: compara reserved + p_batch_size (o valor PÓS-incremento) contra
    -- o limite, não reserved isolado (que é o valor PRÉ-incremento na WHERE de
    -- um UPDATE) — senão uma reserva parcialmente dentro do limite passa e
    -- estoura o teto pelo tamanho do batch.
    WHERE public.instance_daily_quotas.reserved + p_batch_size <= p_daily_limit
    RETURNING public.instance_daily_quotas.reserved INTO v_reserved;

    IF v_reserved IS NULL THEN
      RETURN;
    END IF;
  END IF;

  UPDATE public.campaign_recipients cr
  SET status = 'pendente', claimed_at = NULL
  WHERE cr.campaign_id = p_campaign_id
    AND cr.status = 'processando'
    AND cr.claimed_at < NOW() - INTERVAL '4 minutes';

  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (cr.retry_after IS NULL OR cr.retry_after <= NOW())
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
