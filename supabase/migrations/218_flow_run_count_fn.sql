-- Função auxiliar para incrementar run_count atomicamente
CREATE OR REPLACE FUNCTION public.increment_flow_run_count(p_flow_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  UPDATE public.flow_automations
  SET
    run_count  = run_count + 1,
    last_run_at = now()
  WHERE id = p_flow_id;
END;
$$;
