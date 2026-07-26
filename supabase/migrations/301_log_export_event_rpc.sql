-- Fase 7.5 do plano de melhorias de Leads: rastro de quem exportou dado
-- pessoal em massa. `log_org_event` (migration 170) é service_role-only —
-- certo pra escritas vindas de Edge Function, mas os exports de CSV
-- (leads e destinatários de campanha) rodam 100% no browser, sem Edge
-- Function no caminho. Esta RPC é o único jeito seguro de logar do client:
-- nunca aceita org_id/actor_id do chamador — resolve os dois internamente
-- (my_org_id()/auth.uid()), então um usuário não pode forjar log em nome
-- de outra org ou de outro membro.
CREATE OR REPLACE FUNCTION public.log_export_event(
  p_event_type text,
  p_count      int,
  p_metadata   jsonb DEFAULT '{}'
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.my_org_id();
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;
  IF p_event_type NOT IN ('leads_exported', 'campaign_recipients_exported') THEN
    RAISE EXCEPTION 'event_type inválido: %', p_event_type USING errcode = 'invalid_parameter_value';
  END IF;

  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    p_event_type,
    p_count || ' registro' || CASE WHEN p_count <> 1 THEN 's' ELSE '' END || ' exportado' || CASE WHEN p_count <> 1 THEN 's' ELSE '' END,
    COALESCE(p_metadata, '{}') || jsonb_build_object('count', p_count)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_export_event(text, int, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_export_event(text, int, jsonb) TO authenticated;
