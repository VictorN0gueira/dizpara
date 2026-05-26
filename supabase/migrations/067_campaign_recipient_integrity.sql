-- Migration 067: integridade de campanha quando leads são deletados
--
-- Problema: campaign_recipients tem ON DELETE CASCADE em leads(id).
-- Quando um lead é deletado, o recipient some silenciosamente e
-- campaigns.total_recipients fica defasado.
--
-- Solução: trigger BEFORE DELETE em campaign_recipients que decrementa
-- campaigns.total_recipients apenas para recipients ainda pendentes
-- (enviados/falhou já foram contabilizados nos outros contadores).

CREATE OR REPLACE FUNCTION sync_campaign_total_on_recipient_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Só decrementa se o recipient ainda não foi processado (pendente ou processando)
  -- Evita descontar duas vezes o que já foi contado como enviado/falhou
  IF OLD.status IN ('pendente', 'processando') THEN
    UPDATE campaigns
    SET total_recipients = GREATEST(0, total_recipients - 1)
    WHERE id = OLD.campaign_id;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER trg_campaign_recipient_delete
  BEFORE DELETE ON campaign_recipients
  FOR EACH ROW
  EXECUTE FUNCTION sync_campaign_total_on_recipient_delete();
