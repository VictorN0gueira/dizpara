-- RPC: channel_best_send_hour — sugere o horário do dia (0-23, hora local
-- do servidor) com maior taxa de resposta nas últimas 90 dias, para o canal
-- informado. Só faz sentido para WhatsApp (usa replied_at; email usa
-- open_count/click_count agregados, não tem sinal de resposta por horário).
-- Janela de 90 dias + HAVING COUNT(*) >= 10 limitam o custo (nunca escaneia
-- todo o histórico) e evitam sugerir horário com base em amostra pequena.

CREATE OR REPLACE FUNCTION public.channel_best_send_hour(p_channel text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH scoped AS (
    SELECT cr.sent_at, cr.replied_at
    FROM public.campaign_recipients cr
    JOIN public.campaigns c ON c.id = cr.campaign_id
    WHERE c.org_id = public.my_org_id() AND c.channel = p_channel
      AND cr.sent_at IS NOT NULL AND cr.sent_at > now() - interval '90 days'
  ),
  by_hour AS (
    SELECT EXTRACT(HOUR FROM sent_at) AS hour,
           COUNT(*) AS total,
           COUNT(replied_at) AS replied
    FROM scoped
    GROUP BY 1
    HAVING COUNT(*) >= 10
  )
  SELECT jsonb_build_object(
    'best_hour',   (SELECT hour FROM by_hour ORDER BY (replied::numeric / total) DESC LIMIT 1),
    'reply_rate',  (SELECT ROUND((replied::numeric / total) * 100, 1) FROM by_hour ORDER BY (replied::numeric / total) DESC LIMIT 1),
    'sample_size', (SELECT total FROM by_hour ORDER BY (replied::numeric / total) DESC LIMIT 1)
  );
$$;

REVOKE ALL ON FUNCTION public.channel_best_send_hour(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.channel_best_send_hour(text) TO authenticated;
