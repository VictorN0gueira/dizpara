-- ─────────────────────────────────────────────────────────────────────────────
-- 195: Radar — pausar monitores excedentes no downgrade + log de arquivamento
--
-- C2 (crítico): o trigger enforce_radar_monitor_limit só roda em INSERT/UPDATE da
-- própria tabela radar_monitors. Quando o PLANO da org muda (downgrade via Stripe),
-- nada pausa os monitores ativos acima do novo limite — eles continuariam varrendo
-- e consumindo cota/API acima do plano contratado. Esta RPC é chamada pelo
-- stripe-webhook após cada rebaixamento de plano para pausar o excedente.
--
-- Também adiciona registro de atividade no arquivamento de oportunidades (antes só
-- o aceite logava), fechando a trilha de auditoria.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── prune_radar_monitors_to_plan: pausa monitores ativos além do limite ───────
-- Mantém ATIVOS os mais ANTIGOS (até o limite do plano); pausa os mais recentes.
CREATE OR REPLACE FUNCTION public.prune_radar_monitors_to_plan(p_org_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan   text;
  v_limit  integer;
  v_paused integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  IF v_plan IS NULL THEN RETURN 0; END IF;

  v_limit := public.plan_resource_limit(v_plan, 'radar_monitors');

  WITH ranked AS (
    SELECT id, row_number() OVER (ORDER BY created_at ASC) AS rn
    FROM public.radar_monitors
    WHERE org_id = p_org_id AND active = true
  )
  UPDATE public.radar_monitors m
     SET active = false
    FROM ranked r
   WHERE m.id = r.id AND r.rn > v_limit;

  GET DIAGNOSTICS v_paused = ROW_COUNT;

  IF v_paused > 0 THEN
    PERFORM public.log_org_event(
      p_org_id, NULL, 'radar_monitors_paused_downgrade',
      v_paused || ' monitor' || CASE WHEN v_paused > 1 THEN 'es' ELSE '' END || ' pausado' || CASE WHEN v_paused > 1 THEN 's' ELSE '' END,
      jsonb_build_object('paused', v_paused, 'plan', v_plan, 'limit', v_limit)
    );
  END IF;

  RETURN v_paused;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_radar_monitors_to_plan(uuid) FROM public, anon, authenticated;

-- ── Trigger: pausa o excedente sempre que o PLANO da org muda ─────────────────
-- Mais robusto que chamar no webhook em cada handler: captura QUALQUER caminho de
-- mudança de plano (Stripe, ajuste manual de admin, etc.). No upgrade é no-op
-- (limite maior → nada a pausar). Não recursa (mexe em radar_monitors, não em organizations).
CREATE OR REPLACE FUNCTION public._trg_prune_radar_on_plan_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.plan IS DISTINCT FROM OLD.plan THEN
    PERFORM public.prune_radar_monitors_to_plan(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prune_radar_on_plan_change ON public.organizations;
CREATE TRIGGER trg_prune_radar_on_plan_change
  AFTER UPDATE OF plan ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public._trg_prune_radar_on_plan_change();

-- ── radar_archive_opportunity: recria adicionando log de atividade ────────────
CREATE OR REPLACE FUNCTION public.radar_archive_opportunity(p_lead_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org   uuid := public.my_org_id();
  v_count integer;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  UPDATE public.leads
     SET radar_status = 'arquivado'
   WHERE id = ANY(p_lead_ids)
     AND org_id = v_org
     AND radar_status = 'pendente';

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'radar_leads_archived',
      v_count || ' oportunidade' || CASE WHEN v_count > 1 THEN 's' ELSE '' END,
      jsonb_build_object('count', v_count)
    );
  END IF;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.radar_archive_opportunity(uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.radar_archive_opportunity(uuid[]) TO authenticated;
