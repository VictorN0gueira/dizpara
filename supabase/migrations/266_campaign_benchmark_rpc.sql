-- RPC: campaign_benchmark — compara uma campanha concluída com a média (e
-- ranking) das outras campanhas concluídas do mesmo canal na mesma org.
-- Agrega sobre `campaigns` (uma linha por campanha, já pré-agregada com
-- sent_count/failed_count/etc.), nunca sobre campaign_recipients — evita
-- full-scan pesado em orgs com muitos destinatários.

CREATE OR REPLACE FUNCTION public.campaign_benchmark(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH target AS (
    SELECT id, org_id, channel, sent_count, failed_count, total_recipients,
           open_count, click_count, started_at, completed_at
    FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ),
  peers AS (
    SELECT c.*,
           CASE WHEN c.total_recipients > 0 THEN c.sent_count::numeric / c.total_recipients ELSE 0 END AS delivery_rate
    FROM public.campaigns c, target t
    WHERE c.org_id = t.org_id AND c.channel = t.channel
      AND c.status = 'concluida' AND c.total_recipients > 0
  ),
  ranked AS (
    SELECT id, RANK() OVER (ORDER BY delivery_rate DESC) AS rnk, COUNT(*) OVER () AS total
    FROM peers
  )
  SELECT jsonb_build_object(
    'sample_size',          (SELECT COUNT(*) FROM peers WHERE id <> p_campaign_id),
    'avg_delivery_rate',    (SELECT AVG(delivery_rate) FROM peers WHERE id <> p_campaign_id),
    'avg_failure_rate',     (SELECT AVG(failed_count::numeric / total_recipients) FROM peers WHERE id <> p_campaign_id),
    'avg_open_rate',        (SELECT AVG(open_count::numeric / sent_count) FROM peers WHERE id <> p_campaign_id AND sent_count > 0),
    'avg_click_rate',       (SELECT AVG(click_count::numeric / sent_count) FROM peers WHERE id <> p_campaign_id AND sent_count > 0),
    'avg_duration_seconds', (SELECT AVG(EXTRACT(EPOCH FROM (completed_at - started_at))) FROM peers WHERE id <> p_campaign_id AND completed_at IS NOT NULL AND started_at IS NOT NULL),
    'rank',                 (SELECT rnk FROM ranked WHERE id = p_campaign_id),
    'total_ranked',         (SELECT total FROM ranked WHERE id = p_campaign_id)
  );
$$;

REVOKE ALL ON FUNCTION public.campaign_benchmark(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_benchmark(uuid) TO authenticated;

CREATE INDEX IF NOT EXISTS idx_campaigns_org_channel_status_completed
  ON public.campaigns (org_id, channel, status)
  WHERE status = 'concluida';
