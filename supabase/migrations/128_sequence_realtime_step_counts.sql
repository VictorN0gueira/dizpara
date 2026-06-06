-- Migration 128: Trigger para atualizar total_sent/total_failed de campaign_steps em tempo real
--
-- Sem esse trigger, os contadores de step só são escritos quando o step completa.
-- Com ele, cada UPDATE de recipient dispara a atualização incremental no step correto,
-- permitindo que a timeline mostre progresso ao vivo durante execução.

CREATE OR REPLACE FUNCTION public.campaign_steps_update_counts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Só atualiza quando o status do recipient mudou E o recipient pertence a um step
  IF TG_OP = 'UPDATE'
     AND OLD.status IS DISTINCT FROM NEW.status
     AND NEW.step_id IS NOT NULL
  THEN
    UPDATE public.campaign_steps
    SET
      total_sent   = (
        SELECT COUNT(*) FROM public.campaign_recipients
        WHERE step_id = NEW.step_id AND status = 'enviado'
      ),
      total_failed = (
        SELECT COUNT(*) FROM public.campaign_recipients
        WHERE step_id = NEW.step_id AND status = 'falhou'
      )
    WHERE id = NEW.step_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaign_steps_counts
  AFTER UPDATE ON public.campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION public.campaign_steps_update_counts();
