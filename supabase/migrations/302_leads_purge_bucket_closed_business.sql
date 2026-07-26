-- Fase 8.4 do plano de melhorias de Leads: business_status do Google já é
-- capturado e nunca virava ação — lead de empresa fechada permanentemente é
-- lixo garantido ocupando capacidade. Novo bucket no "Liberar espaço",
-- mesmo padrão dos 4 já existentes (migration 297) — preview e purga
-- continuam compartilhando a MESMA função de predicado.
CREATE OR REPLACE FUNCTION public.leads_in_purge_bucket(p_org_id uuid, p_bucket text)
RETURNS TABLE(id uuid)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT l.id FROM public.leads l
  WHERE l.org_id = p_org_id
    AND l.lgpd_erased_at IS NULL -- já anonimizado não faz sentido "purgar" de novo
    AND (
      (p_bucket = 'radar_arquivado' AND l.radar_status = 'arquivado')
      OR (p_bucket = 'descartado' AND l.status = 'descartado')
      OR (p_bucket = 'sem_contato' AND l.phone IS NULL AND l.email IS NULL)
      OR (p_bucket = 'antigo_sem_contato' AND l.created_at < now() - interval '12 months'
          AND NOT EXISTS (
            SELECT 1 FROM public.campaign_recipients cr
            WHERE cr.lead_id = l.id AND cr.status IN ('enviado', 'abriu', 'clicou')
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.whatsapp_messages wm WHERE wm.lead_id = l.id
          ))
      OR (p_bucket = 'fechado_permanentemente' AND l.business_status = 'CLOSED_PERMANENTLY')
    );
$$;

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

  IF p_bucket NOT IN ('radar_arquivado', 'descartado', 'sem_contato', 'antigo_sem_contato', 'fechado_permanentemente') THEN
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
