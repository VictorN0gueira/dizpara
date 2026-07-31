-- ─────────────────────────────────────────────────────────────────────────────
-- 383: sync_campaign_total_on_recipient_delete ganha SECURITY DEFINER
--
-- PROBLEMA (Ultimate Code Review, achado 7.12 — MÉDIO):
--   sync_campaign_total_on_recipient_delete (migration 067) é um trigger
--   BEFORE DELETE em campaign_recipients que decrementa campaigns.total_recipients.
--   Sem SECURITY DEFINER, o UPDATE em campaigns roda com o papel do usuário
--   que disparou o DELETE, sujeito a RLS. Se um member (sem permissão de
--   UPDATE em campaigns) deletar um recipient por um caminho que não passa
--   pelo wrapper delete_campaign() (migration 186, que já roda como postgres
--   e bypassa RLS pra deleção de campanha inteira), o UPDATE casa 0 linhas
--   silenciosamente (RESTRICTIVE policy filtra a linha do alvo, não lança
--   exceção) — total_recipients nunca decrementa e fica inflado pra sempre.
--
-- FIX: SECURITY DEFINER + SET search_path = public, mesmo padrão já aplicado
--   às dezenas de funções corrigidas nas Fases 2/3 desta auditoria. Nenhuma
--   outra linha de lógica muda.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.sync_campaign_total_on_recipient_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status IN ('pendente', 'processando') THEN
    UPDATE public.campaigns
    SET total_recipients = GREATEST(0, total_recipients - 1)
    WHERE id = OLD.campaign_id;
  END IF;
  RETURN OLD;
END;
$$;
