-- 606 — Lista de domínios que o enriquecimento de leads pelo site NÃO lê (pedido do dono do site).
-- Aplicar com: psql -v ON_ERROR_STOP=1 -1 (uma transação; o runbook usa `cat | psql`, que SEGUE depois de um erro). NÃO colocar BEGIN/COMMIT aqui.
--
-- Por quê: o robô (`DizParaBot`, User-Agent com a URL /bot) promete ao dono de um site que ele pode pedir para NÃO ser lido (além do
-- robots.txt). O pedido chega por e-mail e a administração do DizPara o registra aqui. A leitura passa a ser recusada em DOIS pontos:
--   * enqueue_lead_enrichment: o lead cujo site está bloqueado nem entra na fila (e não gasta cota);
--   * claim_lead_enrichment_requests: uma linha já enfileirada ANTES do bloqueio sai com website NULL — o worker a encerra como
--     skipped/no_website e a vaga volta (nenhum site foi tocado).
-- Casa o domínio e todos os subdomínios (exemplo.com.br bloqueia www.exemplo.com.br e loja.exemplo.com.br, mas NÃO meuexemplo.com.br
-- nem exemplo.com.br.outro.com). A tabela guarda só o domínio, o motivo (código) e a data — nenhum dado pessoal do solicitante.
--
-- 3ª barreira (a mais importante): o WORKER consulta a lista com o ORIGIN que de fato vai buscar (já normalizado pelo `new URL`, em
-- punycode) antes de qualquer pedido — o normalizador SQL nunca precisa acertar sozinho entradas esquisitas de leads.website. Motivo
-- `domain_blocked` (devolve a vaga; não marca o lead como tentado).
--
-- Só service_role. As funções reescritas (enqueue, claim e settle) são cópias das da 605 com mudanças mínimas e marcadas ("NOVO 606"):
-- a assinatura é a mesma, então CREATE OR REPLACE mantém o ACL (conferido no bloco final). A tabela de eventos guarda a trilha de
-- bloqueios e desbloqueios (sem dado pessoal).

SET lock_timeout = '3s';

-- Sufixos PÚBLICOS (e plataformas de sites hospedados) que nunca podem ser bloqueados como "o domínio de alguém": bloquear `com.br` ou
-- `wixsite.com` bloquearia um país ou milhares de sites de uma vez. Fonte única do CHECK da tabela e da função de bloqueio. A lista é um
-- piso, não um teto: a função de bloqueio TAMBÉM recusa qualquer domínio que case com muitos hosts distintos (p_force confirma).
CREATE OR REPLACE FUNCTION public.site_enrich_is_public_suffix(p_domain text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT p_domain ~ '^(com|net|org|gov|edu|co|ac|or|ne|go|mil|me|ltd|plc|nom|gob|gouv|asso|sch)\.[a-z]{2}$'
      OR p_domain ~ '^(adm|adv|agr|am|arq|art|bio|blog|cim|cng|cnt|coop|ecn|eco|edu|emp|eng|esp|etc|eti|far|flog|fm|fnd|fot|fst|g12|ggf|imb|ind|inf|jor|jus|leg|lel|mat|med|mil|mp|mus|not|ntr|odo|ppg|pro|psc|psi|qsl|radio|rec|slg|srv|taxi|teo|tmp|trd|tur|tv|vet|vlog|wiki|zlg)\.br$'
      OR p_domain ~ '^[a-z]{2}\.(gov|leg|jus|mp)\.br$'
      OR p_domain IN ('blogspot.com', 'blogspot.com.br', 'wixsite.com', 'wixstudio.io', 'wordpress.com', 'github.io', 'gitlab.io', 'herokuapp.com',
                      'vercel.app', 'netlify.app', 'web.app', 'firebaseapp.com', 'myshopify.com', 'weebly.com', 'webflow.io', 'pages.dev',
                      'workers.dev', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com', 'appspot.com', 'carrd.co', 'notion.site',
                      'squarespace.com', 'sites.google.com', 'lojaintegrada.com.br', 'mercadoshops.com.br', 'tray.com.br', 'umbler.net');
$$;

CREATE TABLE IF NOT EXISTS public.site_enrich_blocked_domains (
  domain     text PRIMARY KEY
             CHECK (length(domain) <= 253
                    AND domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
                    AND NOT public.site_enrich_is_public_suffix(domain)),
  reason     text NOT NULL DEFAULT 'owner_request' CHECK (reason IN ('owner_request', 'legal', 'other')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Trilha de auditoria (só acrescenta): quem pediu o quê e quando — inclusive a REVERSÃO de um pedido do dono do site, que a tabela acima
-- (DELETE) não guardaria. Sem dado pessoal: domínio, ação, motivo, data.
CREATE TABLE IF NOT EXISTS public.site_enrich_blocklist_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  domain     text NOT NULL,
  action     text NOT NULL CHECK (action IN ('block', 'unblock')),
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.site_enrich_blocked_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_enrich_blocklist_events ENABLE ROW LEVEL SECURITY;
-- O default privileges do schema public dá ALL a anon/authenticated em tabela nova: nomear as TRÊS roles (CLAUDE.md).
REVOKE ALL ON public.site_enrich_blocked_domains FROM PUBLIC, anon, authenticated;
-- A trilha só acrescenta: o default privileges do Supabase dá ALL ao service_role em tabela nova, então ele é revogado EXPLICITAMENTE antes do GRANT.
REVOKE ALL ON public.site_enrich_blocklist_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.site_enrich_blocked_domains TO service_role;
GRANT SELECT, INSERT ON public.site_enrich_blocklist_events TO service_role;

COMMENT ON TABLE public.site_enrich_blocked_domains IS
  'Domínios (e subdomínios) que o enriquecimento de leads pelo site não lê, a pedido do dono do site. Só domínio, motivo e data. Só service_role.';
COMMENT ON TABLE public.site_enrich_blocklist_events IS
  'Trilha append-only dos bloqueios e desbloqueios da lista de domínios (sem dado pessoal). Só service_role.';

-- Normaliza o que a administração digita ou o que está em leads.website. Espelha o que o worker busca (`new URL` do WHATWG em
-- enrich-run.ts: normalizeWebsite): tira tab/CR/LF (o URL parser os ignora), trata "\" como "/", remove esquema, barras iniciais, credenciais,
-- caminho/consulta/fragmento, porta, ponto final e "www."; minúsculas. Devolve NULL se não sobrar um nome de domínio válido (IDN em Unicode
-- e host com %-codificação caem aqui: o worker consulta a lista com o ORIGIN já normalizado pelo `new URL` — punycode — que este SQL entende;
-- o SQL é a 2ª barreira, nunca a única).
CREATE OR REPLACE FUNCTION public.site_enrich_normalize_domain(p_input text)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  WITH s1 AS (
    SELECT replace(regexp_replace(lower(btrim(coalesce(p_input, ''), E' \t\r\n')), '[\t\r\n]', '', 'g'), '\', '/') AS v
  ), s2 AS (
    SELECT regexp_replace(regexp_replace(v, '^[a-z][a-z0-9+.-]*://+', ''), '^/+', '') AS v FROM s1
  ), s3 AS (
    SELECT split_part(split_part(split_part(v, '/', 1), '?', 1), '#', 1) AS auth FROM s2
  ), s4 AS (
    SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(auth, '^.*@', ''), ':[0-9]*$', ''), '\.$', ''), '^www\.', '') AS host FROM s3
  )
  SELECT CASE
    WHEN length(host) <= 253 AND host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' THEN host
  END FROM s4;
$$;

-- O site (ou domínio) está bloqueado? Casa o próprio domínio e qualquer subdomínio. plpgsql: normaliza UMA vez (a versão SQL inline o
-- avaliava de novo a cada linha da lista).
CREATE OR REPLACE FUNCTION public._site_enrich_blocked(p_website text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_h text := public.site_enrich_normalize_domain(p_website);
BEGIN
  IF v_h IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.site_enrich_blocked_domains b
    WHERE v_h = b.domain OR right(v_h, length(b.domain) + 1) = '.' || b.domain
  );
END;
$$;

-- Administração: bloqueia um domínio. Devolve quantos leads (de TODAS as organizações) e quantos hosts distintos têm esse domínio no campo
-- "site", para a administração decidir se também atende um pedido de apagamento pelo fluxo de titulares (/meus-dados). Um domínio que
-- case com mais de 20 hosts distintos só é bloqueado com p_force => true (rede de segurança contra um sufixo público que a lista não conheça).
CREATE OR REPLACE FUNCTION public.site_enrich_block_domain(p_domain text, p_reason text DEFAULT 'owner_request', p_force boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_hosts CONSTANT integer := 20;
  v_domain text := public.site_enrich_normalize_domain(p_domain);
  v_added  integer := 0;
  v_leads  integer;
  v_hosts  integer;
BEGIN
  IF v_domain IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_domain');
  END IF;
  IF public.site_enrich_is_public_suffix(v_domain) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'public_suffix');
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('owner_request', 'legal', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_reason');
  END IF;

  -- o filtro por substring é só para não normalizar a tabela inteira (o domínio só tem [a-z0-9.-]: sem curinga de LIKE)
  SELECT count(*)::integer, count(DISTINCT x.h)::integer INTO v_leads, v_hosts
  FROM public.leads l
  CROSS JOIN LATERAL (SELECT public.site_enrich_normalize_domain(l.website) AS h) x
  WHERE l.website IS NOT NULL AND lower(l.website) LIKE '%' || v_domain || '%' AND x.h IS NOT NULL
    AND (x.h = v_domain OR right(x.h, length(v_domain) + 1) = '.' || v_domain);

  IF v_hosts > c_max_hosts AND NOT COALESCE(p_force, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_hosts', 'domain', v_domain, 'matching_hosts', v_hosts, 'matching_leads', v_leads);
  END IF;

  INSERT INTO public.site_enrich_blocked_domains (domain, reason) VALUES (v_domain, p_reason) ON CONFLICT (domain) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  IF v_added = 1 THEN
    INSERT INTO public.site_enrich_blocklist_events (domain, action, reason) VALUES (v_domain, 'block', p_reason);
  END IF;

  RETURN jsonb_build_object('ok', true, 'domain', v_domain, 'added', v_added = 1, 'matching_leads', v_leads, 'matching_hosts', v_hosts);
END;
$$;

CREATE OR REPLACE FUNCTION public.site_enrich_unblock_domain(p_domain text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_domain  text := public.site_enrich_normalize_domain(p_domain);
  v_removed integer := 0;
BEGIN
  IF v_domain IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_domain');
  END IF;
  DELETE FROM public.site_enrich_blocked_domains WHERE domain = v_domain;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  IF v_removed = 1 THEN
    INSERT INTO public.site_enrich_blocklist_events (domain, action) VALUES (v_domain, 'unblock');
  END IF;
  RETURN jsonb_build_object('ok', true, 'domain', v_domain, 'removed', v_removed = 1);
END;
$$;

-- ── enqueue: cópia da 605 + UMA linha (NOVO 606) ────────────────────────────────────────────────────────────────────────────────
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
      -- NOVO 606: o dono do site pediu para não ser lido
      AND NOT public._site_enrich_blocked(l.website)
      -- quem pediu para parar, está em pausa ou foi descartado não ganha canal novo nem gasta cota
      AND l.unsubscribed_email IS NOT TRUE AND l.unsubscribed_whatsapp IS NOT TRUE AND l.contact_pause_at IS NULL AND l.status <> 'descartado'
      AND (p_force OR l.site_enriched_at IS NULL OR l.site_enriched_at < now() - make_interval(days => c_window_days))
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

-- ── claim: cópia da 605 + UMA condição (NOVO 606) ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_lead_enrichment_requests(p_batch_size integer DEFAULT 5)
RETURNS TABLE (queue_id uuid, org_id uuid, lead_id uuid, website text, attempts integer, max_attempts integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  -- LEFT JOIN: lead excluído (a fila não tem FK), apagado por LGPD ou com o domínio BLOQUEADO (NOVO 606) => website NULL e o worker
  -- encerra a linha (skipped/no_website, vaga estornada: nenhum site foi tocado)
  SELECT u.id, u.org_id, u.lead_id, CASE WHEN l.lgpd_erased_at IS NULL AND NOT public._site_enrich_blocked(l.website) THEN l.website END, u.attempts, u.max_attempts
  FROM upd u LEFT JOIN public.leads l ON l.id = u.lead_id AND l.org_id = u.org_id;
END;
$$;

-- ── settle: cópia da 605 com DUAS constantes alteradas (NOVO 606) ──────────────────────────────────────────────────────────────────
-- 'domain_blocked' (o worker recusou o site pela lista, nenhum pedido chegou a ele) devolve a vaga; 'no_website' e 'domain_blocked' NÃO
-- marcam o lead como tentado: um bloqueio feito por engano e desfeito depois não pode trancar o lead por 30 dias.
CREATE OR REPLACE FUNCTION public.settle_lead_enrichment(
  p_queue_id uuid, p_attempt integer, p_outcome text, p_reason text DEFAULT NULL, p_contacts jsonb DEFAULT NULL,
  p_pages integer DEFAULT NULL, p_bytes integer DEFAULT NULL, p_duration_ms integer DEFAULT NULL, p_retry_in_seconds integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- worker_timeout NÃO está aqui: as tentativas que o esgotaram já tocaram o site (e um site que derruba o worker de propósito não pode ler de graça)
  c_refund_reasons CONSTANT text[] := ARRAY['invalid_url', 'social_site', 'platform_site', 'no_website', 'bad_url', 'bad_port',
    'blocked_host', 'unresolved', 'lead_gone', 'lead_opted_out', 'payment_required', 'org_not_enabled', 'domain_blocked', 'worker_error'];
  -- motivos que não dizem nada sobre o SITE: não marcam o lead como "tentado" (senão a janela de 30 dias o trancaria depois de o
  -- pagamento voltar, de a organização entrar no lançamento ou de o worker se recuperar)
  c_no_mark_reasons CONSTANT text[] := ARRAY['payment_required', 'org_not_enabled', 'no_website', 'domain_blocked', 'worker_timeout', 'worker_error'];
  v_q       public.lead_enrichment_queue%ROWTYPE;
  v_outcome text := p_outcome;
  v_reason  text := CASE WHEN p_reason ~ '^[a-z0-9_]{1,60}$' THEN p_reason END;
  v_apply   jsonb := '{}'::jsonb;
  v_socials integer := 0;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('done', 'skipped', 'retry', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_outcome');
  END IF;

  SELECT * INTO v_q FROM public.lead_enrichment_queue
  WHERE id = p_queue_id AND status = 'processing' AND attempts = p_attempt FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE id = p_queue_id AND status = 'processing') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'stale_attempt');
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'not_processing');
  END IF;

  IF v_outcome = 'retry' THEN
    IF v_q.attempts < v_q.max_attempts THEN
      UPDATE public.lead_enrichment_queue SET
        status = 'pending', claimed_at = NULL, result_reason = v_reason,
        next_attempt_at = now() + make_interval(secs => least(greatest(COALESCE(p_retry_in_seconds, (60 * (2 ^ (v_q.attempts - 1)))::integer), 30), 3600))
      WHERE id = v_q.id;
      PERFORM public._log_lead_enrichment(v_q.org_id, v_q.lead_id, 'retry', v_reason, p_pages, p_bytes, p_duration_ms, false, 0);
      RETURN jsonb_build_object('ok', true, 'status', 'pending');
    END IF;
    v_outcome := 'failed';
    v_reason := COALESCE(v_reason, 'retry_exhausted');
  END IF;

  IF v_outcome = 'done' THEN
    v_apply := public._apply_lead_site_contacts(v_q.lead_id, v_q.org_id, COALESCE(p_contacts, '{}'::jsonb));
    IF (v_apply ->> 'lead_gone')::boolean THEN
      v_outcome := 'skipped';
      v_reason := 'lead_gone';
    ELSIF (v_apply ->> 'blocked') IS NOT NULL THEN
      v_outcome := 'skipped';
      v_reason := v_apply ->> 'blocked';
    ELSIF COALESCE((v_apply ->> 'deduped')::boolean, false) THEN
      -- contato já presente em outro lead da org: o lead é marcado como lido ('found'/'empty'), mas o motivo fica VISÍVEL no log e na
      -- fila (franquia legítima que perdeu o e-mail repetido deixa rastro, em vez de um "empty" sem explicação)
      v_reason := 'contact_in_org';
    END IF;
  ELSIF v_reason IS NULL OR NOT (v_reason = ANY (c_no_mark_reasons)) THEN
    -- marca a tentativa no lead para o mesmo site morto não voltar à fila todo dia (a janela de 30 dias do enqueue)
    UPDATE public.leads SET site_enriched_at = now(), site_enriched_result = v_outcome
    WHERE id = v_q.lead_id AND org_id = v_q.org_id AND lgpd_erased_at IS NULL;
  END IF;

  -- a vaga volta ao mês em que foi cobrada, mas só nos casos sem contato com o site de terceiro (ver o cabeçalho). Um 'done' que virou
  -- skipped (lead apagado/descadastrado DEPOIS da leitura) já leu o site: não estorna, senão criar+apagar o lead logo após o claim
  -- (API pública) daria leitura grátis de site alheio.
  IF v_outcome <> 'done' AND p_outcome <> 'done' AND v_reason = ANY (c_refund_reasons) THEN
    UPDATE public.lead_enrichment_usage_monthly SET count = greatest(count - 1, 0)
    WHERE org_id = v_q.org_id AND month_start = v_q.quota_month;
  END IF;

  UPDATE public.lead_enrichment_queue SET status = v_outcome, completed_at = now(), claimed_at = NULL, result_reason = v_reason
  WHERE id = v_q.id;

  v_socials := (CASE WHEN (v_apply ->> 'instagram')::boolean THEN 1 ELSE 0 END)
             + (CASE WHEN (v_apply ->> 'facebook')::boolean THEN 1 ELSE 0 END)
             + (CASE WHEN (v_apply ->> 'linkedin')::boolean THEN 1 ELSE 0 END)
             + (CASE WHEN (v_apply ->> 'whatsapp')::boolean THEN 1 ELSE 0 END);
  PERFORM public._log_lead_enrichment(v_q.org_id, v_q.lead_id, v_outcome, v_reason, p_pages, p_bytes, p_duration_ms,
                                      COALESCE((v_apply ->> 'email')::boolean, false), v_socials);

  RETURN jsonb_build_object('ok', true, 'status', v_outcome, 'applied', v_apply);
END;
$$;

-- ── privilégios: PUBLIC, anon e authenticated NOMEADOS ──────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.site_enrich_is_public_suffix(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_enrich_normalize_domain(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._site_enrich_blocked(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_enrich_block_domain(text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_enrich_unblock_domain(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_enrich_is_public_suffix(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_enrich_normalize_domain(text) TO service_role;
GRANT EXECUTE ON FUNCTION public._site_enrich_blocked(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_enrich_block_domain(text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_enrich_unblock_domain(text) TO service_role;
-- O CHECK da tabela de domínios chama site_enrich_is_public_suffix COMO O USUÁRIO que escreve; como só service_role escreve na tabela,
-- o EXECUTE restrito basta (conferido no teste: service_role insere, authenticated nem chega ao CHECK).

-- ── verificação: a migration falha inteira se algo ficou aberto ou se uma função reescrita perdeu a linha nova ──────────────────────
DO $$
DECLARE
  f text;
  r text;
BEGIN
  FOREACH f IN ARRAY ARRAY['site_enrich_blocked_domains', 'site_enrich_blocklist_events'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_table_privilege(r, 'public.' || f, 'SELECT') OR has_table_privilege(r, 'public.' || f, 'INSERT')
         OR has_table_privilege(r, 'public.' || f, 'UPDATE') OR has_table_privilege(r, 'public.' || f, 'DELETE') THEN
        RAISE EXCEPTION '606: % ainda tem acesso a public.%', r, f;
      END IF;
    END LOOP;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || f)::regclass) THEN
      RAISE EXCEPTION '606: RLS desligada em %', f;
    END IF;
  END LOOP;
  IF has_table_privilege('service_role', 'public.site_enrich_blocklist_events', 'UPDATE') OR has_table_privilege('service_role', 'public.site_enrich_blocklist_events', 'DELETE') THEN
    RAISE EXCEPTION '606: a trilha de eventos deixou de ser append-only (service_role atualiza/apaga)';
  END IF;

  FOREACH f IN ARRAY ARRAY[
    'public.site_enrich_is_public_suffix(text)',
    'public.site_enrich_normalize_domain(text)',
    'public._site_enrich_blocked(text)',
    'public.site_enrich_block_domain(text, text, boolean)',
    'public.site_enrich_unblock_domain(text)',
    'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)',
    'public.claim_lead_enrichment_requests(integer)',
    'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)'
  ] LOOP
    FOREACH r IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '606: % ainda executa %', r, f;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION '606: service_role perdeu o EXECUTE de %', f;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('enqueue_lead_enrichment', 'claim_lead_enrichment_requests', 'settle_lead_enrichment', 'site_enrich_block_domain')) <> 4 THEN
    RAISE EXCEPTION '606: apareceu uma sobrecarga (a assinatura de enqueue/claim/settle/block mudou?)';
  END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)'::regprocedure) NOT LIKE '%domain_blocked%' THEN
    RAISE EXCEPTION '606: settle não contém o motivo domain_blocked';
  END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%_site_enrich_blocked(l.website)%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.claim_lead_enrichment_requests(integer)'::regprocedure) NOT LIKE '%_site_enrich_blocked(l.website)%' THEN
    RAISE EXCEPTION '606: enqueue/claim não contêm a checagem de domínio bloqueado';
  END IF;
  IF public.site_enrich_normalize_domain('https://WWW.Exemplo.com.br:8080/contato?x=1') IS DISTINCT FROM 'exemplo.com.br' THEN
    RAISE EXCEPTION '606: site_enrich_normalize_domain não normaliza como o esperado';
  END IF;
END $$;

RESET lock_timeout;
NOTIFY pgrst, 'reload schema';
