-- Fix crítico: radar_accept_opportunity (191/193) e radar_accept_opportunity_srv
-- (283) chamavam net.http_post com body convertido pra ::text, mas a assinatura
-- real da extensão pg_net instalada (0.14.0) é
--   net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds int)
-- ou seja, body é jsonb, não text. Isso fazia TODA chamada de net.http_post()
-- lançar "function net.http_post(...) does not exist" (42883) — e como é dentro
-- da MESMA função/transação do UPDATE que aceita o lead, o erro fazia rollback
-- de tudo: o UPDATE radar_status='aceito' era desfeito junto. Resultado: "Aceitar"
-- oportunidade SEMPRE falhava (desde a criação do Radar, migration 193), enquanto
-- "Recusar" (radar_archive_opportunity, que não chama net.http_post) funcionava
-- normalmente — daí a mensagem trocada era um 404 genérico do PostgREST em vez do
-- erro real (PostgREST devolve o corpo do erro postgres, mas a causa raiz só
-- aparece testando a RPC direto). Fix: remover o `::text` — body já é jsonb.

CREATE OR REPLACE FUNCTION public.radar_accept_opportunity(p_lead_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org   uuid := public.my_org_id();
  v_url   text;
  v_token text;
  v_count integer := 0;
  v_rec   record;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  FOR v_rec IN
    UPDATE public.leads
       SET radar_status = 'aceito'
     WHERE id = ANY(p_lead_ids)
       AND org_id = v_org
       AND radar_status = 'pendente'
    RETURNING id, org_id
  LOOP
    v_count := v_count + 1;
    IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
      PERFORM net.http_post(
        url     := v_url || '/functions/v1/trigger-processor',
        headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_token),
        body    := jsonb_build_object('event', 'lead_created', 'lead_id', v_rec.id::text, 'org_id', v_rec.org_id::text)
      );
    END IF;
  END LOOP;

  IF v_count > 0 THEN
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'radar_leads_accepted',
      v_count || ' oportunidade' || CASE WHEN v_count > 1 THEN 's' ELSE '' END,
      jsonb_build_object('count', v_count)
    );
  END IF;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.radar_accept_opportunity(uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.radar_accept_opportunity(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.radar_accept_opportunity_srv(
  p_org_id      uuid,
  p_lead_ids    uuid[],
  p_tag         text DEFAULT NULL,
  p_campaign_id uuid DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url          text;
  v_token        text;
  v_count        integer := 0;
  v_rec          record;
  v_clean_tag    text;
  v_accepted_ids uuid[] := '{}';
BEGIN
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'p_org_id é obrigatório' USING errcode = 'check_violation';
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  FOR v_rec IN
    UPDATE public.leads
       SET radar_status = 'aceito'
     WHERE id = ANY(p_lead_ids)
       AND org_id = p_org_id
       AND radar_status = 'pendente'
    RETURNING id, org_id
  LOOP
    v_count := v_count + 1;
    v_accepted_ids := array_append(v_accepted_ids, v_rec.id);
    IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
      PERFORM net.http_post(
        url     := v_url || '/functions/v1/trigger-processor',
        headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_token),
        body    := jsonb_build_object('event', 'lead_created', 'lead_id', v_rec.id::text, 'org_id', v_rec.org_id::text)
      );
    END IF;
  END LOOP;

  IF v_count = 0 THEN
    RETURN 0;
  END IF;

  v_clean_tag := nullif(trim(COALESCE(p_tag, '')), '');
  IF v_clean_tag IS NOT NULL THEN
    UPDATE public.leads l
       SET tags = array(SELECT DISTINCT unnest(COALESCE(l.tags, '{}') || ARRAY[v_clean_tag]))
     WHERE l.id = ANY(v_accepted_ids);
  END IF;

  IF p_campaign_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.campaigns c WHERE c.id = p_campaign_id AND c.org_id = p_org_id) THEN
    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT p_campaign_id, lead_id, 'pendente' FROM unnest(v_accepted_ids) AS lead_id
    ON CONFLICT (campaign_id, lead_id) DO NOTHING;
  END IF;

  PERFORM public.log_org_event(
    p_org_id, NULL, 'radar_leads_auto_accepted',
    v_count || ' oportunidade' || CASE WHEN v_count > 1 THEN 's' ELSE '' END,
    jsonb_build_object('count', v_count, 'tag', v_clean_tag, 'campaign_id', p_campaign_id)
  );

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.radar_accept_opportunity_srv(uuid, uuid[], text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.radar_accept_opportunity_srv(uuid, uuid[], text, uuid) TO service_role;
