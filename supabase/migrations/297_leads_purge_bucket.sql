-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 5.3 (+ 7.5/7.6) do plano de melhorias de Leads: "Liberar espaço" —
-- a peça que torna o teto de capacidade gerenciável em vez de punitivo.
-- Sempre acionada pelo usuário, nunca automática, restrita a owner/admin,
-- auditada (org_activity_log). Buckets: arquivados do Radar · descartados
-- · sem telefone e sem e-mail · com mais de 12 meses e nunca contatados.
--
-- Preview e purga compartilham a MESMA função de predicado
-- (leads_in_purge_bucket) — nunca duplicar a regra de bucket em dois
-- lugares, mesma lição do bug do filtro de export (Fase 1).
-- ═══════════════════════════════════════════════════════════════════════════════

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
    );
$$;

REVOKE ALL ON FUNCTION public.leads_in_purge_bucket(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.leads_in_purge_bucket(uuid, text) TO authenticated, service_role;

-- Pré-visualização: contagem + amostra de nomes, nunca deleta nada.
-- Qualquer membro pode pré-visualizar (só a purga em si é restrita).
CREATE OR REPLACE FUNCTION public.preview_leads_purge_bucket(p_bucket text)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.my_org_id();
  v_total  int;
  v_sample jsonb;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  SELECT count(*) INTO v_total
  FROM public.leads_in_purge_bucket(v_org_id, p_bucket);

  SELECT jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'created_at', l.created_at))
  INTO v_sample
  FROM (
    SELECT l.id, l.name, l.created_at
    FROM public.leads l
    WHERE l.id IN (SELECT id FROM public.leads_in_purge_bucket(v_org_id, p_bucket))
    ORDER BY l.created_at DESC
    LIMIT 10
  ) l;

  RETURN jsonb_build_object('total', v_total, 'sample', COALESCE(v_sample, '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.preview_leads_purge_bucket(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_leads_purge_bucket(text) TO authenticated;

-- Purga real — restrita a owner/admin, auditada. Retorna quantos foram
-- apagados (o trigger de contagem, migration 294, já decrementa
-- leads_stored automaticamente via trg_count_leads_deleted_capacity).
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

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_leads_bucket(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_leads_bucket(text) TO authenticated;
