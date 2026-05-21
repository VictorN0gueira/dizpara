-- Sprint 3: A/B Test tracking
-- Adds variant tracking to recipients and winner field to campaigns

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS variant_index SMALLINT;

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS ab_winner_variant SMALLINT;

COMMENT ON COLUMN public.campaign_recipients.variant_index IS 'Index (0-based) of the body variant sent to this recipient';
COMMENT ON COLUMN public.campaigns.ab_winner_variant IS 'Winning variant index after auto-winner selection at 30% send threshold';
