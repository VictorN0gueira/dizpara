-- ─────────────────────────────────────────────────────────────────────────────
-- 391: claim_pending_flow_runs (achado 10.3 — ALTO)
--
-- PROBLEMA: o modo `resume_pending` de flow-processor (cron a cada minuto)
-- fazia um SELECT simples de runs com status='pending' e resume_at vencido,
-- e só marcava cada run como 'running' DEPOIS, dentro de resumeDelayedRun —
-- sem claim atômico. Se um lote de 50 runs demorasse mais de 1 minuto pra
-- processar (chamadas reais de WhatsApp/IA), a próxima invocação do cron
-- selecionava os MESMOS runs ainda 'pending' e processava em paralelo —
-- mensagens duplicadas, cota de IA cobrada 2x pelo mesmo nó.
--
-- FIX: claim atômico via UPDATE ... FOR UPDATE SKIP LOCKED (mesmo padrão já
-- usado por claim_campaign_recipients) — cada run só pode ser devolvido por
-- UMA chamada concorrente desta função.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_pending_flow_runs(p_limit INT DEFAULT 50)
RETURNS SETOF public.flow_automation_runs
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.flow_automation_runs
  SET status = 'running'
  WHERE id IN (
    SELECT id FROM public.flow_automation_runs
    WHERE status = 'pending' AND resume_at <= now()
    ORDER BY resume_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
$$;

REVOKE ALL ON FUNCTION public.claim_pending_flow_runs(INT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.claim_pending_flow_runs(INT) TO service_role;
