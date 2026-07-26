-- Fase 8.3 do plano de melhorias de Leads: "Sugerir o que apagar por valor,
-- não por categoria fixa" — ranqueia candidatos combinando sinais que já
-- existem (sem contato + nunca contatado + score baixo + antigo + empresa
-- fechada), em vez dos 4 buckets fixos da migration 297. Ajuda a limpar sem
-- perder lead bom: só entra na lista quem acumula PELO MENOS 3 pontos de
-- sinal negativo (ex.: "antigo" sozinho não é motivo suficiente).
CREATE OR REPLACE FUNCTION public.suggest_leads_to_purge(p_limit int DEFAULT 50)
RETURNS TABLE(
  id uuid, name text, created_at timestamptz, lead_score int,
  value_score int, reasons text[]
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH scored AS (
    SELECT
      l.id, l.name, l.created_at, l.lead_score,
      (CASE WHEN l.phone IS NULL AND l.email IS NULL THEN 3 ELSE 0 END)
      + (CASE WHEN NOT EXISTS (
          SELECT 1 FROM public.campaign_recipients cr
          WHERE cr.lead_id = l.id AND cr.status IN ('enviado', 'abriu', 'clicou')
        ) AND NOT EXISTS (
          SELECT 1 FROM public.whatsapp_messages wm WHERE wm.lead_id = l.id
        ) THEN 2 ELSE 0 END)
      + (CASE WHEN coalesce(l.lead_score, 0) < 40 THEN 2 ELSE 0 END)
      + (CASE WHEN l.created_at < now() - interval '6 months' THEN 1 ELSE 0 END)
      + (CASE WHEN l.business_status = 'CLOSED_PERMANENTLY' THEN 3 ELSE 0 END)
      AS value_score,
      array_remove(ARRAY[
        CASE WHEN l.phone IS NULL AND l.email IS NULL THEN 'sem_contato' END,
        CASE WHEN NOT EXISTS (
          SELECT 1 FROM public.campaign_recipients cr
          WHERE cr.lead_id = l.id AND cr.status IN ('enviado', 'abriu', 'clicou')
        ) AND NOT EXISTS (
          SELECT 1 FROM public.whatsapp_messages wm WHERE wm.lead_id = l.id
        ) THEN 'nunca_contatado' END,
        CASE WHEN coalesce(l.lead_score, 0) < 40 THEN 'score_baixo' END,
        CASE WHEN l.created_at < now() - interval '6 months' THEN 'antigo' END,
        CASE WHEN l.business_status = 'CLOSED_PERMANENTLY' THEN 'negocio_fechado' END
      ], NULL) AS reasons
    FROM public.leads l
    WHERE l.org_id = public.my_org_id()
      AND l.lgpd_erased_at IS NULL
  )
  SELECT s.id, s.name, s.created_at, s.lead_score, s.value_score, s.reasons
  FROM scored s
  WHERE s.value_score >= 3
  ORDER BY s.value_score DESC, s.created_at ASC
  LIMIT LEAST(p_limit, 200);
$$;

REVOKE ALL ON FUNCTION public.suggest_leads_to_purge(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_leads_to_purge(int) TO authenticated;

-- Purga por seleção individual (o usuário escolhe quais da sugestão
-- realmente quer apagar, desmarcando o que quiser manter) — mesmas
-- restrições e auditoria de purge_leads_bucket (migration 297/299).
CREATE OR REPLACE FUNCTION public.purge_selected_leads(p_ids uuid[])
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

  IF p_ids IS NULL OR array_length(p_ids, 1) IS NULL OR array_length(p_ids, 1) > 200 THEN
    RAISE EXCEPTION 'Lista de ids inválida (1 a 200)' USING errcode = 'invalid_parameter_value';
  END IF;

  DELETE FROM public.leads
  WHERE id = ANY(p_ids) AND org_id = v_org_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    PERFORM public.log_org_event(
      v_org_id, auth.uid(), 'leads_bucket_purged',
      v_count || ' lead' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' apagado' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' (sugestão inteligente)',
      jsonb_build_object('bucket', 'smart_suggestion', 'count', v_count)
    );
  END IF;

  UPDATE public.organizations o
  SET storage_exhausted_notified_at = NULL
  WHERE o.id = v_org_id
    AND (o.leads_storage_cap IS NULL OR o.leads_stored < o.leads_storage_cap);

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_selected_leads(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_selected_leads(uuid[]) TO authenticated;
