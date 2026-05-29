-- ─────────────────────────────────────────────────────────────────────────────
-- 100: Downgrade automático — desativar instâncias WhatsApp excedentes
-- Problema: cliente faz downgrade Business→Pro mas mantém as 2 instâncias extras
-- ativas. Elas continuam recebendo mensagens e usando quota de IA.
-- Solução: trigger AFTER UPDATE em organizations.plan que marca excedentes
-- como 'disconnected' quando o novo plano tem limite menor.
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
  -- Só age quando o plano muda de fato
  IF NEW.plan = OLD.plan THEN RETURN NEW; END IF;

  v_new_limit := public.plan_resource_limit(NEW.plan, 'whatsapp_instances');
  v_old_limit := public.plan_resource_limit(OLD.plan, 'whatsapp_instances');

  -- Só age se o novo limite é menor que o anterior (downgrade real)
  IF v_new_limit >= v_old_limit THEN RETURN NEW; END IF;

  -- Marca como disconnected as instâncias que excedem o novo limite,
  -- ordenando pelas mais antigas primeiro (mantém as mais recentes ativas,
  -- invertido: mantém as primeiras criadas e desativa as novas).
  -- Lógica: ordenar por created_at ASC → pegar as que estão além do limite.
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
    OFFSET v_new_limit   -- pula as primeiras v_new_limit (que ficam)
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deactivate_excess_whatsapp ON public.organizations;
CREATE TRIGGER trg_deactivate_excess_whatsapp
  AFTER UPDATE OF plan ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.deactivate_excess_whatsapp_on_downgrade();
