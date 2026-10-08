-- 608 — Fase 3 do enriquecimento pelo site: correções da revisão de segurança independente (2026-10-08). A 607 já está aplicada; o texto dela
-- não muda, estas duas funções são recriadas aqui com a MESMA assinatura (o ACL é preservado e conferido no fim).
-- Aplicar com: psql -v ON_ERROR_STOP=1 -1 (uma transação). NÃO colocar BEGIN/COMMIT aqui.
--
-- 1) enqueue_lead_enrichment: o mínimo de 24 h entre leituras do MESMO lead lia só leads.site_enriched_at, coluna que QUALQUER membro grava
--    (a RLS de leads libera UPDATE em todas as colunas): zerá-la e clicar de novo martelava o site de terceiro, e a promessa pública ("só é
--    relido depois de 24 h", Ajuda e /bot) era falsa. Agora a trava lê também a FILA (lead_enrichment_queue: só service_role, retenção de 7
--    dias): linha criada nas últimas 24 h que ainda esteja na fila ou tenha tocado o site segura o lead. Linha encerrada por motivo que NÃO
--    diz nada sobre o site (a mesma lista c_refund_reasons do settle: falha nossa, pagamento, domínio bloqueado...) não segura — senão uma
--    falha do worker trancaria o lead por um dia sem nenhuma leitura. Copia a 607 + este predicado (conferido por diff).
-- 2) claim_lead_enrichment_requests: opt-out, pausa e descarte só eram conferidos no enqueue e DEPOIS da leitura (settle): um lead que
--    respondeu PARAR depois de enfileirado ainda tinha o site lido (com o interruptor geral desligado a linha espera dias na fila). Agora o
--    claim devolve website NULL para ele; o worker encerra a linha como no_website, a vaga volta e o lead NÃO é marcado como tentado.
--    Definição VIVA de 2026-10-08 (idêntica à da 606) + o predicado novo no CASE final.

SET lock_timeout = '3s';

-- ── 1) enqueue: trava de 24 h também pela fila ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enqueue_lead_enrichment(
  p_org_id uuid, p_lead_ids uuid[], p_priority integer DEFAULT 0, p_force boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_batch  CONSTANT integer := 500;
  c_window_days CONSTANT integer := 30;
  -- a releitura forçada (botão da tela) fura a janela de 30 dias, mas não vira martelo: no mínimo 24 h desde a última leitura
  c_force_min_hours CONSTANT integer := 24;
  -- motivos de encerramento que NÃO dizem nada sobre o site do lead (mesma lista de settle_lead_enrichment: c_refund_reasons)
  c_untouched_reasons CONSTANT text[] := ARRAY['invalid_url', 'social_site', 'platform_site', 'no_website', 'bad_url', 'bad_port',
    'blocked_host', 'unresolved', 'lead_gone', 'lead_opted_out', 'payment_required', 'org_not_enabled', 'domain_blocked', 'worker_error'];
  v_month    date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_limit    integer;
  v_used     integer;
  v_enqueued integer := 0;
BEGIN
  IF p_org_id IS NULL OR p_lead_ids IS NULL OR cardinality(p_lead_ids) = 0 THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0);
  END IF;
  IF cardinality(p_lead_ids) > c_max_batch THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_too_large');
  END IF;
  IF public.check_subscription_active(p_org_id) IS DISTINCT FROM 'ok' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payment_required');
  END IF;
  -- interruptor do banco (ligado + vigência do texto legal ou organização antecipada)
  IF NOT public.site_enrich_enabled_for(p_org_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_enabled');
  END IF;

  v_limit := public.get_org_resource_limit(p_org_id, 'lead_enrichment_monthly');

  -- Trava a linha do contador (org+mês) com FOR UPDATE: duas chamadas simultâneas (2 abas, retentativa) leem a mesma contagem se o
  -- lock for compartilhado (CLAUDE.md). A ordem de locks é contador -> fila; settle trava fila -> contador, mas só MODIFICA a linha
  -- da fila depois do contador, então o índice único da fila nunca espera por ele (sem ciclo).
  INSERT INTO public.lead_enrichment_usage_monthly (org_id, month_start, count) VALUES (p_org_id, v_month, 0) ON CONFLICT DO NOTHING;
  SELECT count INTO v_used FROM public.lead_enrichment_usage_monthly WHERE org_id = p_org_id AND month_start = v_month FOR UPDATE;

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0, 'quota_exhausted', true, 'quota_limit', v_limit, 'quota_used', v_used);
  END IF;

  WITH cand AS (
    SELECT l.id FROM public.leads l
    WHERE l.id = ANY (p_lead_ids)
      AND l.org_id = p_org_id
      AND l.lgpd_erased_at IS NULL
      AND l.website IS NOT NULL AND btrim(l.website) <> ''
      -- o dono do site pediu para não ser lido
      AND NOT public._site_enrich_blocked(l.website)
      -- quem pediu para parar, está em pausa ou foi descartado não ganha canal novo nem gasta cota
      AND l.unsubscribed_email IS NOT TRUE AND l.unsubscribed_whatsapp IS NOT TRUE AND l.contact_pause_at IS NULL AND l.status <> 'descartado'
      AND (l.site_enriched_at IS NULL OR l.site_enriched_at < now() - CASE WHEN p_force THEN make_interval(hours => c_force_min_hours) ELSE make_interval(days => c_window_days) END)
      -- NOVO 608: a mesma trava de 24 h pela FILA, que o usuário não escreve (site_enriched_at ele zera com um PATCH em leads)
      AND NOT EXISTS (
        SELECT 1 FROM public.lead_enrichment_queue r
        WHERE r.lead_id = l.id
          AND r.created_at > now() - make_interval(hours => c_force_min_hours)
          AND (r.status IN ('pending', 'processing') OR r.result_reason IS NULL OR r.result_reason <> ALL (c_untouched_reasons))
      )
      -- o filtro de "já está na fila" vem ANTES do LIMIT: com 5 vagas e os 5 primeiros ids já enfileirados, o ON CONFLICT descartaria
      -- todos depois do corte e nenhum lead novo entraria
      AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue a WHERE a.lead_id = l.id AND a.status IN ('pending', 'processing'))
    ORDER BY array_position(p_lead_ids, l.id)
    LIMIT v_limit - v_used
  ), ins AS (
    INSERT INTO public.lead_enrichment_queue (org_id, lead_id, priority, quota_month)
    SELECT p_org_id, cand.id, least(greatest(COALESCE(p_priority, 0), -100), 100), v_month FROM cand
    ON CONFLICT (lead_id) WHERE status IN ('pending', 'processing') DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_enqueued FROM ins;

  IF v_enqueued > 0 THEN
    UPDATE public.lead_enrichment_usage_monthly SET count = count + v_enqueued WHERE org_id = p_org_id AND month_start = v_month;
  END IF;

  RETURN jsonb_build_object('ok', true, 'enqueued', v_enqueued, 'quota_limit', v_limit, 'quota_used', v_used + v_enqueued);
END;
$$;

-- ── 2) claim: lead que parou depois de enfileirado não tem o site lido ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_lead_enrichment_requests(p_batch_size integer DEFAULT 5)
 RETURNS TABLE(queue_id uuid, org_id uuid, lead_id uuid, website text, attempts integer, max_attempts integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  -- Justo entre organizações: a 1ª linha de cada org vem antes da 2ª de qualquer uma (round-robin por org, como
  -- get_due_campaign_batches_fair). FIFO global deixaria uma org com 500 leads na fila segurando as outras por horas.
  -- O ranking fica numa CTE própria porque FOR UPDATE não vale na mesma consulta de uma função de janela.
  WITH ranked AS (
    SELECT q.id, q.priority, q.created_at,
           row_number() OVER (PARTITION BY q.org_id ORDER BY q.priority DESC, q.created_at ASC) AS rn
    FROM public.lead_enrichment_queue q
    WHERE (q.status = 'pending' AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now()))
       OR (q.status = 'processing' AND q.claimed_at < now() - interval '2 minutes')
  ), picked AS MATERIALIZED (
    SELECT q.id FROM public.lead_enrichment_queue q
    JOIN ranked r ON r.id = q.id
    -- A elegibilidade é REPETIDA aqui, sobre `q` (não basta a de `ranked`): em READ COMMITTED, se outro worker reivindicou a linha depois
    -- do snapshot deste e antes do lock, o recheck do FOR UPDATE reavalia só `q` — sem este predicado a linha (já 'processing' e fresca)
    -- passaria e seria reivindicada DE NOVO (attempts+1 e dois workers lendo o mesmo site de terceiro).
    WHERE (q.status = 'pending' AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now()))
       OR (q.status = 'processing' AND q.claimed_at < now() - interval '2 minutes')
    ORDER BY r.rn ASC, r.priority DESC, r.created_at ASC
    LIMIT greatest(least(COALESCE(p_batch_size, 5), 20), 1)
    FOR UPDATE OF q SKIP LOCKED
  ), upd AS (
    UPDATE public.lead_enrichment_queue q
    SET status = 'processing', claimed_at = now(), attempts = q.attempts + 1
    FROM picked WHERE q.id = picked.id
    RETURNING q.id, q.org_id, q.lead_id, q.attempts, q.max_attempts
  )
  -- LEFT JOIN: lead excluído (a fila não tem FK), apagado por LGPD, com o domínio BLOQUEADO (606) ou que parou depois de enfileirado
  -- (NOVO 608: PARAR/descadastro, pausa ou descarte) => website NULL e o worker encerra a linha (skipped/no_website, vaga estornada:
  -- nenhum site foi tocado e o lead não é marcado como tentado)
  SELECT u.id, u.org_id, u.lead_id,
         CASE WHEN l.lgpd_erased_at IS NULL AND NOT public._site_enrich_blocked(l.website)
                   AND l.unsubscribed_email IS NOT TRUE AND l.unsubscribed_whatsapp IS NOT TRUE
                   AND l.contact_pause_at IS NULL AND l.status <> 'descartado'
              THEN l.website END,
         u.attempts, u.max_attempts
  FROM upd u LEFT JOIN public.leads l ON l.id = u.lead_id AND l.org_id = u.org_id;
END;
$function$;

-- ── verificação ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  f text;
  r text;
BEGIN
  -- mesmas assinaturas => nenhuma sobrecarga nova e o ACL (só service_role) preservado
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'enqueue_lead_enrichment') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'claim_lead_enrichment_requests') <> 1 THEN
    RAISE EXCEPTION '608: apareceu uma sobrecarga';
  END IF;
  FOREACH f IN ARRAY ARRAY['public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)', 'public.claim_lead_enrichment_requests(integer)'] LOOP
    FOREACH r IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '608: % ainda executa %', r, f;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION '608: service_role perdeu o EXECUTE de %', f;
    END IF;
  END LOOP;
  -- nada que as versões anteriores faziam pode ter sumido na recriação (armadilha do CREATE OR REPLACE)
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%site_enrich_enabled_for(p_org_id)%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%_site_enrich_blocked(l.website)%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%c_force_min_hours%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%c_untouched_reasons%' THEN
    RAISE EXCEPTION '608: enqueue perdeu uma checagem';
  END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.claim_lead_enrichment_requests(integer)'::regprocedure) NOT LIKE '%_site_enrich_blocked(l.website)%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.claim_lead_enrichment_requests(integer)'::regprocedure) NOT LIKE '%l.unsubscribed_email IS NOT TRUE%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.claim_lead_enrichment_requests(integer)'::regprocedure) NOT LIKE '%FOR UPDATE OF q SKIP LOCKED%' THEN
    RAISE EXCEPTION '608: claim perdeu uma checagem';
  END IF;
END $$;

RESET lock_timeout;
NOTIFY pgrst, 'reload schema';
