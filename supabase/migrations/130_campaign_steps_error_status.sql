-- Migration 130: Adiciona 'error' ao CHECK constraint de campaign_steps.status
--
-- O tipo TypeScript CampaignStepStatus inclui 'error' mas o CHECK constraint
-- definido na migration 121 só aceitava ('pending','running','completed','skipped').
-- Se código futuro tentar gravar status='error' num step, o banco rejeitaria
-- com violação de constraint em vez de um erro controlado.
--
-- Postgres não suporta ALTER CONSTRAINT; é necessário drop + recreate.

ALTER TABLE public.campaign_steps
  DROP CONSTRAINT IF EXISTS campaign_steps_status_check;

ALTER TABLE public.campaign_steps
  ADD CONSTRAINT campaign_steps_status_check
  CHECK (status IN ('pending', 'running', 'completed', 'skipped', 'error'));
