-- ─────────────────────────────────────────────────────────────────────────────
-- 103: Adiciona SET search_path à função de downgrade (migration 100)
-- Sem search_path, função SECURITY DEFINER pode ser explorada via schema injection
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.deactivate_excess_whatsapp_on_downgrade()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_limit INTEGER;
  v_old_limit INTEGER;
BEGIN
  IF NEW.plan = OLD.plan THEN RETURN NEW; END IF;

  v_new_limit := public.plan_resource_limit(NEW.plan, 'whatsapp_instances');
  v_old_limit := public.plan_resource_limit(OLD.plan, 'whatsapp_instances');

  IF v_new_limit >= v_old_limit THEN RETURN NEW; END IF;

  UPDATE public.whatsapp_instances
  SET
    status             = 'disconnected',
    qr_code            = NULL,
    webhook_registered = FALSE
  WHERE id IN (
    SELECT id
    FROM public.whatsapp_instances
    WHERE org_id = NEW.id
    ORDER BY created_at ASC
    OFFSET v_new_limit
  );

  RETURN NEW;
END;
$$;
