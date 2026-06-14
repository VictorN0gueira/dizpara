-- ─────────────────────────────────────────────────────────────────────────────
-- 197: prune_radar_monitors_to_plan — desempate estável por id
--
-- A 195 ordenava os monitores ativos por `created_at ASC` para decidir quais pausar
-- no downgrade (mantém os mais antigos). Quando dois monitores têm o MESMO
-- created_at (ex.: criados na mesma transação/batch), o row_number() ficava
-- não-determinístico — em downgrades sucessivos, qual monitor permanece ativo
-- poderia variar. Adiciona `id ASC` como desempate para escolha estável.
-- ─────────────────────────────────────────────────────────────────────────────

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
    SELECT id, row_number() OVER (ORDER BY created_at ASC, id ASC) AS rn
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
