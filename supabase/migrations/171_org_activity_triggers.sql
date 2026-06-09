-- supabase/migrations/171_org_activity_triggers.sql

-- ─── CAMPANHAS ────────────────────────────────────────────────────────────────

-- campaign_created: AFTER INSERT
CREATE OR REPLACE FUNCTION public._trg_log_campaign_created()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    NEW.org_id,
    auth.uid(),
    'campaign_created',
    NEW.name,
    jsonb_build_object('channel', NEW.channel)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_campaign_created ON public.campaigns;
CREATE TRIGGER trg_log_campaign_created
  AFTER INSERT ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_campaign_created();

-- campaign_sent: AFTER UPDATE quando status muda para 'concluida'
CREATE OR REPLACE FUNCTION public._trg_log_campaign_sent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'concluida' THEN
    PERFORM public.log_org_event(
      NEW.org_id,
      auth.uid(),
      'campaign_sent',
      NEW.name,
      jsonb_build_object(
        'channel',    NEW.channel,
        'recipients', NEW.total_recipients,
        'sent',       NEW.sent_count
      )
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_campaign_sent ON public.campaigns;
CREATE TRIGGER trg_log_campaign_sent
  AFTER UPDATE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_campaign_sent();

-- campaign_deleted: BEFORE DELETE
CREATE OR REPLACE FUNCTION public._trg_log_campaign_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    OLD.org_id,
    auth.uid(),
    'campaign_deleted',
    OLD.name,
    jsonb_build_object('channel', OLD.channel)
  );
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_campaign_deleted ON public.campaigns;
CREATE TRIGGER trg_log_campaign_deleted
  BEFORE DELETE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_campaign_deleted();

-- ─── LEADS ────────────────────────────────────────────────────────────────────
-- Usa statement-level trigger com transition table para distinguir:
--   • 1 linha  → lead_deleted      (entity_name = nome do lead)
--   • N linhas → leads_bulk_deleted (entity_name = "N leads excluídos")

CREATE OR REPLACE FUNCTION public._trg_log_leads_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count int;
  v_name  text;
  v_org   uuid;
BEGIN
  -- MIN(uuid) não existe no PostgreSQL; buscamos org_id via subquery separada
  SELECT COUNT(*),
         MIN(COALESCE(name, email, 'Lead sem nome'))
  INTO v_count, v_name
  FROM deleted;

  IF v_count = 0 THEN RETURN NULL; END IF;

  SELECT org_id INTO v_org FROM deleted LIMIT 1;

  IF v_count = 1 THEN
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'lead_deleted', v_name, '{}'::jsonb
    );
  ELSE
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'leads_bulk_deleted',
      v_count || ' lead' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' excluído' || CASE WHEN v_count > 1 THEN 's' ELSE '' END,
      jsonb_build_object('count', v_count)
    );
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[_trg_log_leads_deleted] falhou: %', SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_leads_deleted ON public.leads;
CREATE TRIGGER trg_log_leads_deleted
  AFTER DELETE ON public.leads
  REFERENCING OLD TABLE AS deleted
  FOR EACH STATEMENT EXECUTE FUNCTION public._trg_log_leads_deleted();

-- ─── FORMULÁRIOS ──────────────────────────────────────────────────────────────

-- form_created: AFTER INSERT
CREATE OR REPLACE FUNCTION public._trg_log_form_created()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    NEW.org_id,
    auth.uid(),
    'form_created',
    NEW.title,
    '{}'::jsonb
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_form_created ON public.capture_forms;
CREATE TRIGGER trg_log_form_created
  AFTER INSERT ON public.capture_forms
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_form_created();

-- form_deleted: BEFORE DELETE
CREATE OR REPLACE FUNCTION public._trg_log_form_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    OLD.org_id,
    auth.uid(),
    'form_deleted',
    OLD.title,
    '{}'::jsonb
  );
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_form_deleted ON public.capture_forms;
CREATE TRIGGER trg_log_form_deleted
  BEFORE DELETE ON public.capture_forms
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_form_deleted();
