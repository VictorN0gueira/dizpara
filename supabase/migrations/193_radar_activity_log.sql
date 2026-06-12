-- ─────────────────────────────────────────────────────────────────────────────
-- 193: Registro do Radar de Oportunidades no log de atividades da org
--
-- Eventos registrados em org_activity_log (mesmo padrão da migration 171):
--   • radar_monitor_created  — AFTER INSERT em radar_monitors
--   • radar_monitor_deleted  — BEFORE DELETE em radar_monitors
--   • radar_leads_accepted   — dentro da RPC radar_accept_opportunity
--   • radar_scan_completed   — emitido pelo run-radar-scans (edge function, service role)
--
-- log_org_event é service_role-only, mas funções/triggers SECURITY DEFINER podem
-- chamá-la (rodam como owner). event_type é texto livre (sem constraint).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── radar_monitor_created: AFTER INSERT ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public._trg_log_radar_monitor_created()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    NEW.org_id,
    auth.uid(),
    'radar_monitor_created',
    NEW.query,
    jsonb_build_object('location', NEW.location, 'max_per_scan', NEW.max_per_scan)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_radar_monitor_created ON public.radar_monitors;
CREATE TRIGGER trg_log_radar_monitor_created
  AFTER INSERT ON public.radar_monitors
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_radar_monitor_created();

-- ── radar_monitor_deleted: BEFORE DELETE ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public._trg_log_radar_monitor_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.log_org_event(
    OLD.org_id,
    auth.uid(),
    'radar_monitor_deleted',
    OLD.query,
    jsonb_build_object('location', OLD.location)
  );
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_radar_monitor_deleted ON public.radar_monitors;
CREATE TRIGGER trg_log_radar_monitor_deleted
  BEFORE DELETE ON public.radar_monitors
  FOR EACH ROW EXECUTE FUNCTION public._trg_log_radar_monitor_deleted();

-- ── radar_accept_opportunity: recria (mig 191) adicionando log de aceite ──────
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
        body    := jsonb_build_object('event', 'lead_created', 'lead_id', v_rec.id::text, 'org_id', v_rec.org_id::text)::text
      );
    END IF;
  END LOOP;

  -- Log de atividade (só quando algo foi de fato aceito)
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
