-- Migration 572: emissão dos eventos de webhook de saída via triggers de banco.
--
-- POR QUE TRIGGER E NÃO CÓDIGO DA APLICAÇÃO: leads são criados/alterados por 6+
-- caminhos independentes (UI via PostgREST, API pública, formulário, captura
-- Google Maps, Radar, e os DOIS motores de automação trigger-processor e
-- flow-processor). Emitir no código exigiria lembrar de cada um -- e o CLAUDE.md
-- já documenta 3 recorrências do bug "correção feita num motor e esquecida no
-- irmão". O trigger enxerga a escrita no único lugar por onde TODAS passam.
-- (Mesmo raciocínio dos fire_* de automação -- migration 380 --, com uma
-- diferença deliberada: aqueles IGNORAM service_role pra evitar loop entre
-- motores; estes NÃO ignoram, porque webhook de saída é só notificação
-- unidirecional e um cliente quer saber de TODA mudança, inclusive a feita
-- por automação.)
--
-- SEGURANÇA DA ESCRITA ORIGINAL (blast radius): leads/whatsapp_messages são as
-- tabelas mais quentes do sistema. Cada função (a) sai cedo com um EXISTS
-- indexado (idx_api_webhook_endpoints_org_active) quando a org não tem webhook
-- inscrito no evento -- custo ~zero pra quem não usa --, e (b) envolve TUDO num
-- bloco EXCEPTION WHEN OTHERS que só emite WARNING: um bug aqui NUNCA pode
-- derrubar o INSERT/UPDATE do lead, da mensagem ou da campanha.
--
-- UPDATE OF <colunas>: o trigger de UPDATE só dispara quando o SET toca uma
-- coluna observada -- as atualizações de lead_score/score_factors (as mais
-- frequentes, feitas por motores) nem entram na função.
--
-- `form.submitted` NÃO está aqui: nasce em um único lugar (a Edge Function
-- submit-capture-form), que já tem o lead, o formulário e os campos à mão.
--
-- FONTE ÚNICA da representação pública de lead: api_lead_payload() -- a lista
-- de colunas daqui é a mesma de LEAD_PUBLIC_COLUMNS em
-- supabase/functions/_shared/api/lead-fields.ts (teste de paridade).
-- Excluídos de propósito: score_factors/base_score/behavioral_score_delta
-- (internos), ai_notes (anotações da IA), consent_ip/consent_user_agent/
-- consent_notice_version (evidência LGPD, dado pessoal do titular), photo_url
-- (pode apontar pra URL de terceiro), radar_*, contact_pause_*, processing_at,
-- lgpd_erased_at.

CREATE OR REPLACE FUNCTION public.api_lead_payload(l public.leads)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'id', l.id,
    'name', l.name,
    'email', l.email,
    'phone', l.phone,
    'category', l.category,
    'address', l.address,
    'city', l.city,
    'state', l.state,
    'website', l.website,
    'rating', l.rating,
    'review_count', l.review_count,
    'business_status', l.business_status,
    'cnpj', l.cnpj,
    'company_name', l.company_name,
    'company_size', l.company_size,
    'company_cnae', l.company_cnae,
    'company_state', l.company_state,
    'company_status', l.company_status,
    'company_legal_nature', l.company_legal_nature,
    'company_founded_at', l.company_founded_at,
    'company_capital_social', l.company_capital_social,
    'company_tax_regime', l.company_tax_regime,
    'source', l.source,
    'source_id', l.source_id,
    'status', l.status,
    'tags', to_jsonb(coalesce(l.tags, ARRAY[]::text[])),
    'notes', l.notes,
    'custom_fields', coalesce(l.custom_fields, '{}'::jsonb),
    'lead_score', l.lead_score,
    'is_favorite', l.is_favorite,
    'assigned_to', l.assigned_to,
    'created_by', l.created_by,
    'whatsapp_valid', l.whatsapp_valid,
    'whatsapp_validated_at', l.whatsapp_validated_at,
    'unsubscribed_email', l.unsubscribed_email,
    'unsubscribed_whatsapp', l.unsubscribed_whatsapp,
    'unsubscribed_at', l.unsubscribed_at,
    'unsubscribed_reason', l.unsubscribed_reason,
    'consent_given', l.consent_given,
    'consent_at', l.consent_at,
    'created_at', l.created_at
  );
$$;

REVOKE ALL ON FUNCTION public.api_lead_payload(public.leads) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_lead_payload(public.leads) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Leads: lead.created / lead.status_changed / lead.updated
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trg_api_webhooks_lead_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed text[] := ARRAY[]::text[];
BEGIN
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
          NEW.org_id, 'lead.created', jsonb_build_object('lead', public.api_lead_payload(NEW)));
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
        jsonb_build_object('lead', public.api_lead_payload(NEW),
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
          jsonb_build_object('lead', public.api_lead_payload(NEW), 'changed_fields', to_jsonb(v_changed)));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[trg_api_webhooks_lead_events] lead=% falhou: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_api_webhooks_lead_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_api_webhooks_lead_events() TO service_role;

DROP TRIGGER IF EXISTS trg_api_webhooks_lead_insert ON public.leads;
CREATE TRIGGER trg_api_webhooks_lead_insert
  AFTER INSERT ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.trg_api_webhooks_lead_events();

DROP TRIGGER IF EXISTS trg_api_webhooks_lead_update ON public.leads;
CREATE TRIGGER trg_api_webhooks_lead_update
  AFTER UPDATE OF status, name, email, phone, category, address, city, state, website, rating,
                  tags, notes, custom_fields, cnpj, company_name, assigned_to, is_favorite,
                  unsubscribed_email, unsubscribed_whatsapp
  ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.trg_api_webhooks_lead_events();

-- ─────────────────────────────────────────────────────────────────────────────
-- Mensagem recebida (WhatsApp, Evolution E Meta oficial -- as duas gravam em
-- whatsapp_messages com direction='inbound'): message.received
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trg_api_webhooks_message_received()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF EXISTS (
      SELECT 1 FROM public.api_webhook_endpoints
       WHERE org_id = NEW.org_id AND status = 'active' AND 'message.received' = ANY (events)
    ) THEN
      PERFORM public.enqueue_webhook_event(
        NEW.org_id, 'message.received',
        jsonb_build_object(
          'message', jsonb_build_object(
            'id', NEW.id,
            'lead_id', NEW.lead_id,
            'instance_id', NEW.instance_id,
            'phone', NEW.phone,
            'body', NEW.body,
            'media_type', NEW.media_type,
            'media_url', NEW.media_url,
            'external_id', NEW.external_id,
            'interactive_reply', NEW.interactive_reply,
            'received_at', COALESCE(NEW.sent_at, NEW.created_at)
          ),
          'lead', CASE WHEN NEW.lead_id IS NULL THEN NULL ELSE (
            SELECT jsonb_build_object('id', l.id, 'name', l.name, 'email', l.email, 'phone', l.phone, 'status', l.status)
              FROM public.leads l WHERE l.id = NEW.lead_id AND l.org_id = NEW.org_id
          ) END
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[trg_api_webhooks_message_received] msg=% falhou: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_api_webhooks_message_received() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_api_webhooks_message_received() TO service_role;

DROP TRIGGER IF EXISTS trg_api_webhooks_message_received ON public.whatsapp_messages;
CREATE TRIGGER trg_api_webhooks_message_received
  AFTER INSERT ON public.whatsapp_messages
  FOR EACH ROW
  WHEN (NEW.direction = 'inbound')
  EXECUTE FUNCTION public.trg_api_webhooks_message_received();

-- ─────────────────────────────────────────────────────────────────────────────
-- Campanha concluída: campaign.completed
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trg_api_webhooks_campaign_completed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF EXISTS (
      SELECT 1 FROM public.api_webhook_endpoints
       WHERE org_id = NEW.org_id AND status = 'active' AND 'campaign.completed' = ANY (events)
    ) THEN
      PERFORM public.enqueue_webhook_event(
        NEW.org_id, 'campaign.completed',
        jsonb_build_object('campaign', jsonb_build_object(
          'id', NEW.id,
          'name', NEW.name,
          'channel', NEW.channel,
          'campaign_type', NEW.campaign_type,
          'status', NEW.status,
          'total_recipients', NEW.total_recipients,
          'sent_count', NEW.sent_count,
          'failed_count', NEW.failed_count,
          'open_count', NEW.open_count,
          'click_count', NEW.click_count,
          'started_at', NEW.started_at,
          'completed_at', COALESCE(NEW.completed_at, now())
        ))
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[trg_api_webhooks_campaign_completed] campaign=% falhou: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_api_webhooks_campaign_completed() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_api_webhooks_campaign_completed() TO service_role;

DROP TRIGGER IF EXISTS trg_api_webhooks_campaign_completed ON public.campaigns;
CREATE TRIGGER trg_api_webhooks_campaign_completed
  AFTER UPDATE OF status ON public.campaigns
  FOR EACH ROW
  WHEN (NEW.status = 'concluida' AND OLD.status IS DISTINCT FROM 'concluida')
  EXECUTE FUNCTION public.trg_api_webhooks_campaign_completed();

NOTIFY pgrst, 'reload schema';
