-- Throttle pro e-mail lead_storage_exhausted (Fase 5.4): sem isso, uma org
-- bloqueada por semanas (ex.: Radar rodando toda semana contra uma base
-- cheia) receberia um e-mail a cada tentativa. NULL = nunca notificado ou já
-- resolvido — zerado abaixo quando purge_leads_bucket traz a org de volta
-- abaixo do teto, pra que um futuro esgotamento notifique de novo.
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS storage_exhausted_notified_at timestamptz;

-- CREATE OR REPLACE idêntico à migration 297, só adicionando o reset do
-- throttle ao final — nenhuma outra linha da função original mudou.
CREATE OR REPLACE FUNCTION public.purge_leads_bucket(p_bucket text)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.my_org_id();
  v_role   text := public.my_org_role();
  v_count  int;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Só owner/admin pode liberar espaço' USING errcode = 'insufficient_privilege';
  END IF;

  IF p_bucket NOT IN ('radar_arquivado', 'descartado', 'sem_contato', 'antigo_sem_contato') THEN
    RAISE EXCEPTION 'Bucket inválido: %', p_bucket USING errcode = 'invalid_parameter_value';
  END IF;

  DELETE FROM public.leads
  WHERE id IN (SELECT id FROM public.leads_in_purge_bucket(v_org_id, p_bucket));
  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    PERFORM public.log_org_event(
      v_org_id, auth.uid(), 'leads_bucket_purged',
      v_count || ' lead' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' apagado' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' (' || p_bucket || ')',
      jsonb_build_object('bucket', p_bucket, 'count', v_count)
    );
  END IF;

  UPDATE public.organizations o
  SET storage_exhausted_notified_at = NULL
  WHERE o.id = v_org_id
    AND (o.leads_storage_cap IS NULL OR o.leads_stored < o.leads_storage_cap);

  RETURN v_count;
END;
$$;
