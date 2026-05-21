-- Sprint 5: Denormalized open/click counters for analytics without heavy joins
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS open_count  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS click_count INTEGER NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.increment_campaign_open(p_campaign_id UUID)
RETURNS void LANGUAGE SQL SECURITY DEFINER AS $$
  UPDATE public.campaigns SET open_count = open_count + 1 WHERE id = p_campaign_id;
$$;

CREATE OR REPLACE FUNCTION public.increment_campaign_click(p_campaign_id UUID)
RETURNS void LANGUAGE SQL SECURITY DEFINER AS $$
  UPDATE public.campaigns SET click_count = click_count + 1 WHERE id = p_campaign_id;
$$;

-- Back-fill existing campaigns from campaign_recipients
UPDATE public.campaigns c SET
  open_count  = (SELECT COUNT(*) FROM public.campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('abriu', 'clicou')),
  click_count = (SELECT COUNT(*) FROM public.campaign_recipients r WHERE r.campaign_id = c.id AND r.status = 'clicou');
