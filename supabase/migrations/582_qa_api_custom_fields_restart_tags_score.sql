-- ═══════════════════════════════════════════════════════════════════════════
-- 582: achados do QA ao vivo da API pública (2026-10-03) que moram no BANCO
-- ═══════════════════════════════════════════════════════════════════════════
-- Cada item foi reproduzido ao vivo 2-3 vezes e confirmado por revisão independente do código:
--
--  A. custom_fields atômico (HIGH): PATCH /leads/:id lia o objeto, mesclava em JS e regravava tudo;
--     10 PATCH simultâneos com chaves diferentes deixavam só 1-4 (lost update). Nova RPC
--     api_merge_lead_custom_fields faz a mescla num UPDATE só. (O nó `update_field` do flow-processor
--     tinha o mesmo defeito e passa a usar a mesma RPC.)
--
--  B. restart de campanha zera a tentativa anterior (MEDIUM, API e tela): restart_campaign e
--     api_campaign_restart voltavam o destinatário a 'pendente' mas deixavam delivered_at, read_at,
--     replied_at, error_kind, wa_message_id, retry_count... Consequências medidas no código: os acks
--     da 2ª rodada eram DESCARTADOS (whatsapp-webhook/meta handle-statuses gravam com
--     `.is('delivered_at', null)`), replied_at velho mascarava o sentinela anti-shadow-ban e inflava o
--     health score, e um retry_count >= 3 fazia o 1º erro transitório virar 'falhou' sem retry.
--     Não toca a defesa de cota (release_whatsapp_campaign_quota só lê campaigns.sent_count e
--     status <> 'pendente'). step_id, recipient_type e group_* ficam (identificam o destinatário).
--
--  C. tags (MEDIUM/LOW): (1) DELETE /tags/:nome com outra caixa dizia "deleted:true" mas a tag ficava
--     nos leads (o registry comparava lower(name), o UPDATE dos leads o nome exato): a API passa a
--     tratar o nome como EXATO (a doc já diz "nome exato") => 404 "Tag não encontrada" para a caixa
--     errada. (2) smart_lists.filters não tem CHECK; uma lista com `rules` que não é array derrubava
--     TODA exclusão/renomeação de tag da org com 22023 (api_delete_tag, delete_tag E rename_tag da tela).
--
--  D. score definido pela API não encolhe (LOW): increment_lead_score cortava o delta em +-50; um
--     "definir score" com |delta| > 50 (base 40 -> 100) era puxado para 50 pelo próximo sinal
--     comportamental (100 -> 90 num sinal POSITIVO). O teto agora é GREATEST(50, |delta atual|).
--
-- Corpos colados INTEIROS das definições VIVAS (pg_get_functiondef em 2026-10-03); só os acréscimos
-- "NOVO (582)" são novos. Mesma assinatura => CREATE OR REPLACE preserva a ACL (conferida no dry-run).


-- ── A. custom_fields atômico ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_merge_lead_custom_fields(
  p_lead_id uuid, p_org_id uuid, p_set jsonb, p_remove text[]
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  -- Um UPDATE único: em READ COMMITTED o segundo UPDATE espera o lock da linha e reavalia o SET com o
  -- valor já commitado pelo primeiro, então duas mesclas simultâneas se compõem (nenhuma chave some).
  -- Remove primeiro, depois grava (mesma ordem de applyCustomFieldChanges). null = nenhuma linha.
  UPDATE public.leads
     SET custom_fields =
           (CASE WHEN jsonb_typeof(custom_fields) = 'object' THEN custom_fields ELSE '{}'::jsonb END
              - COALESCE(p_remove, ARRAY[]::text[]))
           || COALESCE(p_set, '{}'::jsonb)
   WHERE id = p_lead_id AND org_id = p_org_id AND lgpd_erased_at IS NULL
  RETURNING custom_fields
$function$;

REVOKE ALL ON FUNCTION public.api_merge_lead_custom_fields(uuid, uuid, jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_merge_lead_custom_fields(uuid, uuid, jsonb, text[]) TO service_role;

-- ── B. restart zera a tentativa anterior ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_campaign_restart(p_org_id uuid, p_actor_id uuid, p_campaign_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status      text;
  v_reset_count int;
BEGIN
  PERFORM public._api_campaign_require_admin(p_org_id, p_actor_id, 'reiniciar');

  SELECT status INTO v_status
    FROM public.campaigns
   WHERE id = p_campaign_id AND org_id = p_org_id
  FOR UPDATE;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status = 'enviando' THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar';
  END IF;

  -- Zera whatsapp_instance_id também: um destinatário apontando pra um chip já
  -- removido da distribuição ficaria órfão (achado 2026-09-04, auditoria multi-chip).
  UPDATE public.campaign_recipients
     SET status = 'pendente',
         sent_at = NULL,
         attempted_at = NULL,
         claimed_at = NULL,
         retry_count = 0,
         retry_after = NULL,
         delivered_at = NULL,
         read_at = NULL,
         replied_at = NULL,
         wa_message_id = NULL,
         error_msg = NULL,
         error_kind = NULL,
         variant_index = NULL,
         message_variant = NULL,
         interactive_kind = NULL,
         interactive_degraded = false,
         interactive_degraded_reason = NULL,
         whatsapp_instance_id = NULL
   WHERE campaign_id = p_campaign_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Sem este reset, uma sequência reiniciada trava pra sempre em 'enviando'
  -- (nenhum step volta a 'pending') -- achado 2026-09-04, migrations 129/474.
  UPDATE public.campaign_steps
     SET status       = 'pending',
         started_at   = NULL,
         completed_at = NULL,
         total_sent   = 0,
         total_failed = 0
   WHERE campaign_id = p_campaign_id;

  UPDATE public.campaign_instance_configs
     SET status = 'active', next_batch_at = NULL
   WHERE campaign_id = p_campaign_id AND status IN ('paused_limit', 'paused_error');

  UPDATE public.campaigns
     SET status = 'rascunho',
         sent_count = 0,
         failed_count = 0,
         started_at = NULL,
         completed_at = NULL,
         sent_today = 0,
         sent_today_date = NULL,
         next_batch_at = NULL,
         next_batch_step_id = NULL,
         pause_reason = NULL,
         consecutive_failures = 0,
         whatsapp_quota_counted_at = NULL,
         open_count = 0,
         click_count = 0,
         ab_winner_variant = NULL,
         ab_winner_selected_at = NULL,
         updated_at = now()
   WHERE id = p_campaign_id AND org_id = p_org_id;

  -- A viva NÃO grava campaign_events no restart, e um event_type novo cairia no
  -- rótulo genérico "Evento" da timeline (campaignEventMeta.tsx não conhece) --
  -- a trilha deste restart fica em org_activity_log ('api_campaign_restarted',
  -- gravada pelo gateway com o dono do token).
  RETURN v_reset_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status text;
  v_org_id uuid := public.my_org_id();
  v_reset_count int;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  -- NOVO (580): só owner/admin reiniciam (a 144 tinha este gate; a 189 o perdeu). Cada
  -- reinício + disparo passou a consumir uma vaga de campanha (578).
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem reiniciar campanhas' USING errcode = 'insufficient_privilege';
  END IF;

  -- NOVO (580): FOR UPDATE (a 144 tinha; a 189 perdeu) -- sem ele um disparo concorrente
  -- já cobrado tinha o counted_at zerado pelo reinício (cobrança em dobro + envio duplicado).
  SELECT status INTO v_status FROM public.campaigns
  WHERE id = p_id AND org_id = v_org_id
  FOR UPDATE;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada' USING errcode = 'no_data_found';
  END IF;

  -- NOVO (580): 'agendada' também (a 144 bloqueava; a tela só mostra o botão em
  -- concluida/pausada/erro).
  IF v_status IN ('enviando', 'agendada') THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar' USING errcode = 'check_violation';
  END IF;

  -- Achado 2026-09-04 (auditoria multi-chip): zera whatsapp_instance_id
  -- também -- sem isso, um recipient que ficou apontando pra um chip já
  -- removido da distribuição continuava órfão mesmo depois de reiniciar.
  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
         attempted_at = NULL,
         claimed_at = NULL,
         retry_count = 0,
         retry_after = NULL,
         delivered_at = NULL,
         read_at = NULL,
         replied_at = NULL,
         wa_message_id = NULL,
         error_msg = NULL,
         error_kind = NULL,
         variant_index = NULL,
         message_variant = NULL,
         interactive_kind = NULL,
         interactive_degraded = false,
         interactive_degraded_reason = NULL,
         whatsapp_instance_id = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Reset de campaign_steps (achado 2026-09-04: perdido desde a migration
  -- 279 -- sem isso, uma sequência reiniciada trava pra sempre em
  -- 'enviando' porque nenhum step volta a 'pending').
  UPDATE public.campaign_steps
  SET status       = 'pending',
      started_at   = NULL,
      completed_at = NULL,
      total_sent   = 0,
      total_failed = 0
  WHERE campaign_id = p_id;

  -- Reativa chips presos, mesmo motivo do resume_campaign.
  UPDATE public.campaign_instance_configs
  SET status = 'active', next_batch_at = NULL
  WHERE campaign_id = p_id AND status IN ('paused_limit', 'paused_error');

  -- 578: autoriza o trigger protect_whatsapp_quota_fields a honrar o zeramento
  -- de whatsapp_quota_counted_at nesta transação (e só neste UPDATE).
  PERFORM set_config('app.trusted_quota_reset', 'true', true);

  UPDATE public.campaigns
  SET status = 'rascunho',
      sent_count = 0,
      failed_count = 0,
      started_at = NULL,
      completed_at = NULL,
      sent_today = 0,
      sent_today_date = NULL,
      next_batch_at = NULL,
      next_batch_step_id = NULL,
      pause_reason = NULL,
      consecutive_failures = 0,
      whatsapp_quota_counted_at = NULL,
      open_count = 0,
      click_count = 0,
      ab_winner_variant = NULL,
      ab_winner_selected_at = NULL,
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  PERFORM set_config('app.trusted_quota_reset', '', true);

  RETURN v_reset_count;
END;
$function$;

-- ── C. tags ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_delete_tag(p_org_id uuid, p_tag text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tag text := nullif(trim(p_tag), '');
  v_leads_count int;
  v_registry_count int;
BEGIN
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'Organização é obrigatória';
  END IF;
  IF v_tag IS NULL THEN
    RAISE EXCEPTION 'Tag é obrigatória';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.leads WHERE org_id = p_org_id AND v_tag = ANY (tags))
     AND NOT EXISTS (SELECT 1 FROM public.tags WHERE org_id = p_org_id AND name = v_tag) THEN -- NOVO (582): nome EXATO, como o UPDATE dos leads
    RAISE EXCEPTION 'Tag não encontrada';
  END IF;

  -- 1. Remove da array de tags dos leads
  UPDATE public.leads SET tags = array_remove(tags, v_tag)
   WHERE v_tag = ANY (tags) AND org_id = p_org_id;
  GET DIAGNOSTICS v_leads_count = ROW_COUNT;

  -- 2. Limpa ação add_tag das automações que apontavam pra essa tag (ação sem
  --    payload.tag é inofensiva: no pior caso não adiciona tag nenhuma)
  UPDATE public.triggers SET action_payload = action_payload - 'tag'
   WHERE org_id = p_org_id AND action_type = 'add_tag' AND action_payload->>'tag' = v_tag;

  -- 3. Condição tag_contains: desabilita o trigger em vez de só apagar a
  --    condição -- apagar sozinho faz o trigger disparar sem filtro nenhum
  UPDATE public.triggers SET conditions = conditions - 'tag_contains', enabled = false
   WHERE org_id = p_org_id AND conditions->>'tag_contains' = v_tag;

  -- 4. Remove a regra inteira das Smart Lists que filtravam por essa tag
  UPDATE public.smart_lists sl
     SET filters = jsonb_set(sl.filters, '{rules}', COALESCE((
           SELECT jsonb_agg(elem) FROM jsonb_array_elements(sl.filters->'rules') AS elem
            WHERE NOT (elem->>'field' = 'tags' AND elem->>'value' = v_tag)), '[]'::jsonb))
   WHERE sl.org_id = p_org_id
     -- NOVO (582): CASE garante que jsonb_array_elements só roda em `rules` que É array (um AND não
     -- garante a ordem de avaliação); smart_lists.filters não tem CHECK e um membro grava qualquer jsonb.
     AND CASE WHEN jsonb_typeof(sl.filters->'rules') = 'array' THEN EXISTS (
           SELECT 1 FROM jsonb_array_elements(sl.filters->'rules') AS elem
            WHERE elem->>'field' = 'tags' AND elem->>'value' = v_tag) ELSE false END;

  -- 5. Remove do registry -- sem isso vira "tag fantasma" imortal em todo picker
  DELETE FROM public.tags WHERE org_id = p_org_id AND name = v_tag; -- NOVO (582): exato
  GET DIAGNOSTICS v_registry_count = ROW_COUNT;

  RETURN jsonb_build_object('leads_updated', v_leads_count, 'registry_removed', v_registry_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_tag(p_tag text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tag text   := nullif(trim(p_tag), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
BEGIN
  IF v_tag IS NULL THEN
    RAISE EXCEPTION 'Tag é obrigatória';
  END IF;

  -- 1. Remove da array de tags dos leads
  UPDATE public.leads
  SET tags = array_remove(tags, v_tag)
  WHERE v_tag = any(tags) AND org_id = v_org_id;
  GET DIAGNOSTICS v_leads_count = ROW_COUNT;

  -- 2. Limpa ação add_tag das automações que apontavam pra essa tag
  --    (ação sem payload.tag é inofensiva — no pior caso não adiciona tag
  --    nenhuma, não passa a agir sobre todo lead)
  UPDATE public.triggers
  SET action_payload = action_payload - 'tag'
  WHERE org_id = v_org_id
    AND action_type = 'add_tag'
    AND action_payload->>'tag' = v_tag;

  -- 3. Condição tag_contains: desabilita o trigger em vez de só apagar a
  --    condição — apagar sozinho faz o trigger disparar sem filtro nenhum
  UPDATE public.triggers
  SET conditions = conditions - 'tag_contains',
      enabled = false
  WHERE org_id = v_org_id
    AND conditions->>'tag_contains' = v_tag;

  -- 4. Remove a regra inteira de Smart Lists que filtravam por essa tag
  UPDATE public.smart_lists sl
  SET filters = jsonb_set(
    sl.filters,
    '{rules}',
    COALESCE((
      SELECT jsonb_agg(elem)
      FROM jsonb_array_elements(sl.filters->'rules') AS elem
      WHERE NOT (elem->>'field' = 'tags' AND elem->>'value' = v_tag)
    ), '[]'::jsonb)
  )
  WHERE sl.org_id = v_org_id
    -- NOVO (582): `rules` que não é array não derruba a exclusão (22023); ver api_delete_tag.
    AND CASE WHEN jsonb_typeof(sl.filters->'rules') = 'array' THEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(sl.filters->'rules') AS elem
      WHERE elem->>'field' = 'tags' AND elem->>'value' = v_tag
    ) ELSE false END;

  -- 5. Remove do registry — sem isso vira "tag fantasma" imortal em todo picker
  DELETE FROM public.tags
  WHERE org_id = v_org_id AND lower(name) = lower(v_tag);

  RETURN v_leads_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rename_tag(p_old text, p_new text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old text   := nullif(trim(p_old), '');
  v_new text   := nullif(trim(p_new), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
BEGIN
  IF v_old IS NULL OR v_new IS NULL THEN
    RAISE EXCEPTION 'Tag antiga e nova são obrigatórias';
  END IF;

  -- Verifica colisão com outra tag já existente antes de alterar qualquer dado
  IF v_old <> v_new AND EXISTS (
    SELECT 1 FROM public.tags
    WHERE org_id = v_org_id AND lower(name) = lower(v_new) AND lower(name) <> lower(v_old)
  ) THEN
    RAISE EXCEPTION 'Já existe uma tag com o nome "%"', v_new
      USING errcode = 'unique_violation';
  END IF;

  -- 1. Renomeia em leads (dedupe pra não duplicar se o lead já tinha as duas)
  UPDATE public.leads
  SET tags = (SELECT array_agg(DISTINCT t) FROM unnest(array_replace(tags, v_old, v_new)) AS t)
  WHERE v_old = any(tags) AND org_id = v_org_id;
  GET DIAGNOSTICS v_leads_count = ROW_COUNT;

  -- 2. Propaga em automações: ação add_tag
  UPDATE public.triggers
  SET action_payload = jsonb_set(action_payload, '{tag}', to_jsonb(v_new))
  WHERE org_id = v_org_id
    AND action_type = 'add_tag'
    AND action_payload->>'tag' = v_old;

  -- 3. Propaga em automações: condição tag_contains
  UPDATE public.triggers
  SET conditions = jsonb_set(conditions, '{tag_contains}', to_jsonb(v_new))
  WHERE org_id = v_org_id
    AND conditions->>'tag_contains' = v_old;

  -- 4. Propaga em Smart Lists: qualquer regra field='tags' com esse valor
  UPDATE public.smart_lists sl
  SET filters = jsonb_set(
    sl.filters,
    '{rules}',
    COALESCE((
      SELECT jsonb_agg(
        CASE
          WHEN elem->>'field' = 'tags' AND elem->>'value' = v_old
          THEN jsonb_set(elem, '{value}', to_jsonb(v_new))
          ELSE elem
        END
      )
      FROM jsonb_array_elements(sl.filters->'rules') AS elem
    ), '[]'::jsonb)
  )
  WHERE sl.org_id = v_org_id
    -- NOVO (582): `rules` que não é array não derruba o renomear (22023); ver api_delete_tag.
    AND CASE WHEN jsonb_typeof(sl.filters->'rules') = 'array' THEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(sl.filters->'rules') AS elem
      WHERE elem->>'field' = 'tags' AND elem->>'value' = v_old
    ) ELSE false END;

  -- 5. Propaga no registry — sem isso a linha antiga fica órfã pra sempre
  UPDATE public.tags
  SET name = v_new
  WHERE org_id = v_org_id AND lower(name) = lower(v_old);

  RETURN v_leads_count;
END;
$function$;

-- ── D. teto do score ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.increment_lead_score(p_lead_id uuid, p_delta integer, p_factor text DEFAULT ''::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base int;
  v_cur int;
  v_cap int;
  v_new_delta int;
BEGIN
  SELECT base_score, behavioral_score_delta
    INTO v_base, v_cur
  FROM public.leads
  WHERE id = p_lead_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- NOVO (582): o teto de +-50 vale para o ACÚMULO de sinais comportamentais, mas um score definido
  -- pela API pode exigir |delta| > 50 (base 40 -> 100 = delta 60, 581); sem isto o próximo sinal
  -- (+5 de e-mail aberto) cortava o delta para 50 e o score DESCIA de 100 para 90. O teto passa a
  -- ser o maior entre 50 e o |delta| que já existe: nunca puxa um delta grande para dentro.
  v_cap := GREATEST(50, abs(v_cur));
  v_new_delta := LEAST(v_cap, GREATEST(-v_cap, v_cur + p_delta));

  UPDATE public.leads
  SET behavioral_score_delta = v_new_delta,
      lead_score = LEAST(100, GREATEST(0, v_base + v_new_delta)),
      score_factors = CASE
        WHEN nullif(trim(p_factor), '') IS NOT NULL
        THEN score_factors || jsonb_build_object('factor', p_factor, 'delta', p_delta, 'at', now())
        ELSE score_factors
      END
  WHERE id = p_lead_id;
END;
$function$;

NOTIFY pgrst, 'reload schema';
