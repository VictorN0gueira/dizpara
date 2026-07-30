-- Fase 1.1 do plano Anti-ban v3 (2026-07-30): o circuit breaker de falhas
-- consecutivas no modo MULTI-INSTÂNCIA nunca dispara de verdade.
--
-- `instConsecFailures` (send-whatsapp/index.ts) é variável local, zerada a
-- cada invocação. Como todo tier de SPEED_CONFIG tem batchSize=1, cada
-- invocação processa exatamente 1 recipient — o contador nunca passa de 1,
-- e o CIRCUIT_BREAKER_THRESHOLD (5) nunca é alcançado, mesmo que a MESMA
-- instância falhe 50 vezes seguidas ao longo de dias. No modo legado o
-- equivalente (`campaigns.consecutive_failures`, migration 117) já é
-- persistido e funciona corretamente.
--
-- Mesma classe de bug que a migration 338 corrigiu para
-- interactive_consec_degradations — mesmo padrão de correção: persiste o
-- contador por instância, sobrevive entre invocações.

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS consec_send_failures integer NOT NULL DEFAULT 0;

-- Sem isto, o fix acima cria um bug novo: reset_stale_paused_error_chips
-- (migration 320) reativa o chip como 'active' após 30min de cooldown, mas
-- nunca zerava um contador que, até esta migration, não existia. Agora que
-- existe e é lido no início do loop, o chip reativado re-trip o breaker na
-- PRIMEIRA falha seguinte, mesmo transitória — exatamente o bug que a
-- migration 314 já corrigiu para o resume_campaign do modo legado
-- (consecutive_failures). Mesmo tratamento aqui.
CREATE OR REPLACE FUNCTION public.reset_stale_paused_error_chips(p_cutoff timestamptz)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH updated AS (
    UPDATE public.campaign_instance_configs cic
    SET status = 'active', next_batch_at = NULL
    FROM public.whatsapp_instances wi
    WHERE cic.instance_id = wi.id
      AND cic.status = 'paused_error'
      AND cic.updated_at <= p_cutoff
      AND wi.status = 'connected'
    RETURNING cic.id, cic.instance_id
  ),
  reset_failures AS (
    UPDATE public.whatsapp_instances
    SET consec_send_failures = 0
    WHERE id IN (SELECT instance_id FROM updated)
  )
  SELECT count(*)::int FROM updated;
$$;

REVOKE ALL ON FUNCTION public.reset_stale_paused_error_chips(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reset_stale_paused_error_chips(timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_stale_paused_error_chips(timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
