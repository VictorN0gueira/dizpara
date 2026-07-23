-- Radar de Oportunidades 2.0 — Fase 2, Task 2.1: auto-aceite por regras.
--
-- radar_monitors ganha critérios opcionais de auto-aceite: quando ativo, o
-- run-radar-scans (service role) avalia cada oportunidade recém-inserida contra
-- auto_accept_criteria e, pra quem bater, aceita na hora (radar_status='aceito'
-- + fan-out ao trigger-processor, igual ao aceite manual), aplica auto_tag
-- (denormalizada, sem cascata de automação) e enfileira em auto_enroll_campaign_id
-- (campaign_recipients), se configurado. As que não batem ficam 'pendente' na
-- Caixa — já contaram cota (Modelo A), aceite automático só decide o destino.
--
-- auto_accept_criteria (jsonb, chaves todas opcionais):
--   require_no_website  boolean — só aceita quem NÃO tem site
--   require_phone       boolean — só aceita quem TEM telefone
--   min_rating           numeric — nota mínima do Google
--   max_reviews          int     — no máximo N avaliações
--   only_operational     boolean — só aceita negócios com business_status OPERATIONAL (ou nulo)

ALTER TABLE public.radar_monitors
  ADD COLUMN IF NOT EXISTS auto_accept boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_accept_criteria jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS auto_enroll_campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_tag text;

-- Variante service-role de radar_accept_opportunity (191/193), que resolve a org
-- via my_org_id() (JWT) e por isso não pode ser chamada pelo run-radar-scans, que
-- roda 100% como service_role sem usuário autenticado. Aqui a org vem de p_org_id,
-- que o run-radar-scans já resolve server-side a partir do próprio radar_monitors
-- (nunca de um body de request externo) — e ainda assim toda escrita em campanha
-- revalida p_campaign_id.org_id = p_org_id antes de inserir, por defesa em profundidade.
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
