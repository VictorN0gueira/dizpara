-- Migration: adiciona campaign_type a campanhas
-- prospecting = dispara automações e move Kanban
-- marketing   = só envia e rastreia entrega, sem automações
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS campaign_type text NOT NULL DEFAULT 'prospecting'
  CHECK (campaign_type IN ('prospecting', 'marketing'));

COMMENT ON COLUMN campaigns.campaign_type IS
  'prospecting = dispara automações e move Kanban | marketing = só envia e rastreia entrega';
