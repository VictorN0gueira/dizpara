-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 7.8 da auditoria completa (2026-07-28): increment_flow_run_count()
-- (migration 218) é SECURITY DEFINER sem SET search_path e sem REVOKE — o
-- Postgres concede EXECUTE a PUBLIC por padrão na criação de função, então
-- qualquer role (anon/authenticated) conseguia chamar
-- rpc('increment_flow_run_count', {p_flow_id: <qualquer_uuid>}) via PostgREST
-- e inflar run_count/last_run_at de qualquer flow de qualquer org, já que a
-- função não valida org_id nem quem chama.
--
-- Único chamador real é flow-processor/index.ts, com o client de
-- service_role — não há motivo pra manter aberto pra anon/authenticated.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.increment_flow_run_count(p_flow_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.flow_automations
  SET
    run_count  = run_count + 1,
    last_run_at = now()
  WHERE id = p_flow_id;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_flow_run_count(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_flow_run_count(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_flow_run_count(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
