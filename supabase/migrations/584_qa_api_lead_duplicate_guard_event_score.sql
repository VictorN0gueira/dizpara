-- ═══════════════════════════════════════════════════════════════════════════
-- 584: duplicata de telefone/site no POST /leads sob concorrência e score correto nos eventos de lead
-- ═══════════════════════════════════════════════════════════════════════════
-- Achados do QA ao vivo da API pública (2026-10-03), confirmados por revisão independente:
--
--  A. POST /leads com o MESMO telefone em paralelo criava várias linhas (10 requisições => até 8 leads).
--     O pré-check da API é um SELECT e o INSERT é outra chamada HTTP (outra transação), e leads não tem
--     índice único por telefone. Trigger BEFORE INSERT só para source = 'api' (custo ZERO para formulário,
--     importação e Radar) que levanta 23505 quando já existe lead da org com o mesmo telefone (só dígitos) ou
--     o mesmo domínio de site: mesma regra de find_existing_duplicate_keys / findDuplicateLead (descartado
--     e anonimizado não contam; domínio de rede social não identifica a empresa).
--     SERIALIZAÇÃO: pega o lock da linha da organização com FOR NO KEY UPDATE -- e NÃO com FOR UPDATE (padrão das
--     migrations 231/493 para triggers em tabelas de recurso): o FOR UPDATE conflita com o FOR KEY SHARE que toda FK
--     para organizations toma (api_webhook_deliveries, notifications, org_activity_log...) e abria um ciclo de
--     deadlock (revisão 2026-10-03): este trigger segura a org e precisa de KEY SHARE no endpoint (enqueue do
--     webhook), enquanto record_webhook_delivery_result segura o endpoint e precisa de KEY SHARE na org (log e
--     notificação da 585). NO KEY UPDATE continua conflitando com ele mesmo e com o UPDATE que o trigger de cota
--     (trg_enforce_and_count_leads_insert, dispara ANTES por ordem alfabética) já faz nessa linha, então as
--     criações pela API da mesma org seguem serializadas -- sem seed de hash, não colide com advisory lock.
--     O RAISE desfaz o leads_stored + 1 do trigger de cota (mesma transação). A API traduz o 23505 no mesmo
--     409 duplicate_lead do pré-check, apontando o lead vencedor.
--
--  B. Eventos lead.created / lead.updated saíam com lead_score nulo ou desatualizado: o trigger do webhook
--     monta o payload a partir de NEW, que não enxerga o score que leads_score_on_change grava na mesma
--     linha (esse trigger AFTER dispara antes do webhook, por ordem alfabética). Passa a reler a linha atual
--     (_api_lead_fresh: um SELECT por chave primária, só quando há endpoint assinando o evento).
--
-- Corpo do trigger de webhook colado INTEIRO da definição VIVA (pg_get_functiondef em 2026-10-03); só as 3
-- chamadas a api_lead_payload mudam. Mesma assinatura => CREATE OR REPLACE preserva a ACL.


-- ── B. payload dos eventos com a linha atual (score recalculado) ─────────────────────
CREATE OR REPLACE FUNCTION public._api_lead_fresh(p_id uuid, p_fallback public.leads)
RETURNS public.leads
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  -- Linha ATUAL do lead (com o que os outros triggers AFTER já gravaram); se sumiu, cai em NEW.
  -- VOLATILE de propósito: cada chamada enxerga as escritas anteriores da mesma transação.
  SELECT coalesce((SELECT l FROM public.leads l WHERE l.id = p_id), p_fallback)
$function$;

REVOKE ALL ON FUNCTION public._api_lead_fresh(uuid, public.leads) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_lead_fresh(uuid, public.leads) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_api_webhooks_lead_events()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_changed text[] := ARRAY[]::text[];
  v_spent   text;
BEGIN
  v_spent := nullif(current_setting('app.whk_bud_' || replace(NEW.org_id::text, '-', ''), true), '');
  IF v_spent IS NOT NULL AND v_spent::integer >= public._api_webhook_txn_budget() THEN
    RETURN NULL;
  END IF;

  BEGIN
    -- Lead anonimizado (LGPD): não exporta nada dele.
    IF NEW.lgpd_erased_at IS NOT NULL THEN
      RETURN NULL;
    END IF;

    IF TG_OP = 'INSERT' THEN
      IF EXISTS (
        SELECT 1 FROM public.api_webhook_endpoints
         WHERE org_id = NEW.org_id AND status = 'active' AND 'lead.created' = ANY (events)
      ) THEN
        PERFORM public.enqueue_webhook_event(
          NEW.org_id, 'lead.created', jsonb_build_object('lead', public.api_lead_payload(public._api_lead_fresh(NEW.id, NEW))));
      END IF;
      RETURN NULL;
    END IF;

    -- UPDATE
    IF NEW.status IS DISTINCT FROM OLD.status AND EXISTS (
      SELECT 1 FROM public.api_webhook_endpoints
       WHERE org_id = NEW.org_id AND status = 'active' AND 'lead.status_changed' = ANY (events)
    ) THEN
      PERFORM public.enqueue_webhook_event(
        NEW.org_id, 'lead.status_changed',
        jsonb_build_object('lead', public.api_lead_payload(public._api_lead_fresh(NEW.id, NEW)),
                           'previous_status', OLD.status, 'status', NEW.status));
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.api_webhook_endpoints
       WHERE org_id = NEW.org_id AND status = 'active' AND 'lead.updated' = ANY (events)
    ) THEN
      IF NEW.name IS DISTINCT FROM OLD.name THEN v_changed := array_append(v_changed, 'name'); END IF;
      IF NEW.email IS DISTINCT FROM OLD.email THEN v_changed := array_append(v_changed, 'email'); END IF;
      IF NEW.phone IS DISTINCT FROM OLD.phone THEN v_changed := array_append(v_changed, 'phone'); END IF;
      IF NEW.category IS DISTINCT FROM OLD.category THEN v_changed := array_append(v_changed, 'category'); END IF;
      IF NEW.address IS DISTINCT FROM OLD.address THEN v_changed := array_append(v_changed, 'address'); END IF;
      IF NEW.city IS DISTINCT FROM OLD.city THEN v_changed := array_append(v_changed, 'city'); END IF;
      IF NEW.state IS DISTINCT FROM OLD.state THEN v_changed := array_append(v_changed, 'state'); END IF;
      IF NEW.website IS DISTINCT FROM OLD.website THEN v_changed := array_append(v_changed, 'website'); END IF;
      IF NEW.rating IS DISTINCT FROM OLD.rating THEN v_changed := array_append(v_changed, 'rating'); END IF;
      IF NEW.tags IS DISTINCT FROM OLD.tags THEN v_changed := array_append(v_changed, 'tags'); END IF;
      IF NEW.notes IS DISTINCT FROM OLD.notes THEN v_changed := array_append(v_changed, 'notes'); END IF;
      IF NEW.custom_fields IS DISTINCT FROM OLD.custom_fields THEN v_changed := array_append(v_changed, 'custom_fields'); END IF;
      IF NEW.cnpj IS DISTINCT FROM OLD.cnpj THEN v_changed := array_append(v_changed, 'cnpj'); END IF;
      IF NEW.company_name IS DISTINCT FROM OLD.company_name THEN v_changed := array_append(v_changed, 'company_name'); END IF;
      IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN v_changed := array_append(v_changed, 'assigned_to'); END IF;
      IF NEW.is_favorite IS DISTINCT FROM OLD.is_favorite THEN v_changed := array_append(v_changed, 'is_favorite'); END IF;
      IF NEW.unsubscribed_email IS DISTINCT FROM OLD.unsubscribed_email THEN v_changed := array_append(v_changed, 'unsubscribed_email'); END IF;
      IF NEW.unsubscribed_whatsapp IS DISTINCT FROM OLD.unsubscribed_whatsapp THEN v_changed := array_append(v_changed, 'unsubscribed_whatsapp'); END IF;

      IF cardinality(v_changed) > 0 THEN
        PERFORM public.enqueue_webhook_event(
          NEW.org_id, 'lead.updated',
          jsonb_build_object('lead', public.api_lead_payload(public._api_lead_fresh(NEW.id, NEW)), 'changed_fields', to_jsonb(v_changed)));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[trg_api_webhooks_lead_events] lead=% falhou: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

-- ── A. trava de duplicata para criações pela API ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public._trg_api_lead_duplicate_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  -- Mesma normalização de find_existing_duplicate_keys e de findDuplicateLead (leads-input.ts).
  v_digits text := regexp_replace(coalesce(NEW.phone, ''), '\D', '', 'g');
  v_domain text := regexp_replace(lower(coalesce(NEW.website, '')), '^https?://(www\.)?|/.*$', '', 'g');
  v_generic constant text[] := ARRAY['instagram.com', 'facebook.com', 'fb.com', 'wa.me', 'api.whatsapp.com', 'whatsapp.com',
                                     'linktr.ee', 'tiktok.com', 'youtube.com', 'twitter.com', 'x.com', 'linkedin.com'];
  v_check_domain boolean;
BEGIN
  v_check_domain := v_domain <> '' AND position('.' IN v_domain) > 0
                    AND v_domain ~ '^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$' AND v_domain <> ALL (v_generic);
  IF v_digits = '' AND NOT v_check_domain THEN
    RETURN NEW; -- sem telefone nem domínio identificável: nada a comparar
  END IF;

  -- Serializa as criações pela API DA ORG (e só elas): quem chega depois espera o commit de quem chegou antes
  -- e então ENXERGA a linha dele (READ COMMITTED: cada consulta abaixo toma um snapshot novo).
  PERFORM 1 FROM public.organizations WHERE id = NEW.org_id FOR NO KEY UPDATE;

  IF v_digits <> '' AND EXISTS (
    SELECT 1 FROM public.leads l
     WHERE l.org_id = NEW.org_id AND l.phone_digits = v_digits
       AND l.status <> 'descartado' AND l.lgpd_erased_at IS NULL
  ) THEN
    RAISE EXCEPTION 'duplicate_lead' USING ERRCODE = '23505', HINT = 'api_duplicate_lead';
  END IF;

  IF v_check_domain AND EXISTS (
    SELECT 1 FROM public.leads l
     WHERE l.org_id = NEW.org_id AND l.status <> 'descartado' AND l.lgpd_erased_at IS NULL
       AND l.website IS NOT NULL AND position(v_domain IN lower(l.website)) > 0
       AND regexp_replace(lower(l.website), '^https?://(www\.)?|/.*$', '', 'g') = v_domain
  ) THEN
    RAISE EXCEPTION 'duplicate_lead' USING ERRCODE = '23505', HINT = 'api_duplicate_lead';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._trg_api_lead_duplicate_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._trg_api_lead_duplicate_guard() TO service_role;

-- Nome DEPOIS de trg_enforce_and_count_leads_insert na ordem alfabética (BEFORE INSERT dispara por nome).
DROP TRIGGER IF EXISTS trg_enforce_leads_api_duplicate ON public.leads;
CREATE TRIGGER trg_enforce_leads_api_duplicate
  BEFORE INSERT ON public.leads
  FOR EACH ROW WHEN (NEW.source = 'api')
  EXECUTE FUNCTION public._trg_api_lead_duplicate_guard();

NOTIFY pgrst, 'reload schema';
