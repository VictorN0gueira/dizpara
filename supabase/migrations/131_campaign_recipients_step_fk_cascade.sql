-- Migration 131: ON DELETE CASCADE em campaign_recipients.step_id
--
-- Problema: o FK step_id → campaign_steps(id) definido na migration 121 não
-- tinha ON DELETE CASCADE. O fluxo de edição de sequência faz:
--   DELETE FROM campaign_steps WHERE campaign_id = p_id
--   INSERT INTO campaign_steps (novos steps)
-- Se a sequência já foi disparada e o advance-sequence criou campaign_recipients
-- com step_id IS NOT NULL, o DELETE falha com erro de FK ("violates foreign key
-- constraint campaign_recipients_step_id_fkey").
--
-- Com CASCADE: ao deletar steps, os campaign_recipients associados (step_id = step.id)
-- são removidos em cascata automaticamente. Os recipients raiz (step_id IS NULL) não
-- são afetados. A campanha precisa ser reiniciada após a edição para que os contadores
-- fiquem consistentes (tratado pela migration no CampaignCreateModal).

ALTER TABLE public.campaign_recipients
  DROP CONSTRAINT IF EXISTS campaign_recipients_step_id_fkey;

ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT campaign_recipients_step_id_fkey
  FOREIGN KEY (step_id)
  REFERENCES public.campaign_steps(id)
  ON DELETE CASCADE;
