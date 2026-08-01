-- Fase 14 da auditoria completa (2026-08-01), achado 14.8 (MÉDIO):
-- radar_accept_opportunity_srv só valida que auto_enroll_campaign_id
-- pertence à mesma org (ownership) antes de inserir o lead aceito como
-- campaign_recipients 'pendente' — nunca checa o STATUS da campanha. Se o
-- monitor aponta pra uma campanha já 'concluida' (o ciclo de envio dela já
-- terminou), os leads aceitos entram como 'pendente' numa campanha que
-- nunca mais vai rodar: somem sem contato nem sinal de erro pro usuário.
--
-- Fix: só enfileira quando a campanha ainda está num estado que de fato vai
-- processar recipients novos.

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
        body    := jsonb_build_object('event', 'lead_created', 'lead_id', v_rec.id::text, 'org_id', v_rec.org_id::text)::text
      );
    END IF;
  END LOOP;

  IF v_count = 0 THEN
    RETURN 0;
  END IF;

  IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/resolve-lead-photos',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || v_token,
        'X-Internal-Token', v_token
      ),
      body    := jsonb_build_object('lead_ids', to_jsonb(v_accepted_ids), 'org_id', p_org_id::text)::text
    );
  END IF;

  v_clean_tag := nullif(trim(COALESCE(p_tag, '')), '');
  IF v_clean_tag IS NOT NULL THEN
    UPDATE public.leads l
       SET tags = array(SELECT DISTINCT unnest(COALESCE(l.tags, '{}') || ARRAY[v_clean_tag]))
     WHERE l.id = ANY(v_accepted_ids);
  END IF;

  -- Fix 14.8: além de pertencer à org, a campanha precisa estar num status
  -- que ainda vai processar recipients novos — 'concluida' já terminou o
  -- ciclo de envio, 'erro' está parada, e enfileirar nelas só produz
  -- recipients fantasma.
  IF p_campaign_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.campaigns c
       WHERE c.id = p_campaign_id AND c.org_id = p_org_id
         AND c.status NOT IN ('concluida', 'erro')
     ) THEN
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
