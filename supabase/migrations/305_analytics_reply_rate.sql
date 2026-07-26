-- Fase 8.7 do plano de melhorias de Leads: "Onde a base responde melhor" —
-- com resposta e histórico de WhatsApp já visíveis (Fase 2.4/8.1), dá pra
-- mostrar taxa de resposta por categoria/região/origem. Pura agregação sobre
-- whatsapp_messages, que já existe e já foi paga — ajuda o cliente a buscar
-- mais do que funciona e parar de gastar cota com o que não converte.
--
-- "Contatado" = lead recebeu ao menos 1 mensagem outbound no período.
-- "Respondeu" = o mesmo lead também tem ao menos 1 mensagem inbound no
-- período. Segmentos com menos de 3 leads contatados são descartados —
-- amostra pequena demais pra taxa significar algo.
CREATE OR REPLACE FUNCTION public.get_analytics_reply_rate(
  p_start timestamptz, p_end timestamptz, p_user_id uuid DEFAULT NULL
)
RETURNS TABLE(dimension text, value text, contacted bigint, replied bigint, reply_rate numeric)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH base AS (
    SELECT
      l.id,
      coalesce(l.category, 'Sem categoria') AS category,
      coalesce(l.state, 'Sem estado') AS state,
      coalesce(l.source, 'Sem origem') AS source,
      bool_or(wm.direction = 'outbound') AS was_contacted,
      bool_or(wm.direction = 'inbound') AS replied
    FROM public.leads l
    JOIN public.whatsapp_messages wm ON wm.lead_id = l.id
    WHERE l.org_id = public.my_org_id()
      AND wm.sent_at BETWEEN p_start AND p_end
      AND (p_user_id IS NULL OR l.assigned_to = p_user_id OR l.created_by = p_user_id)
    GROUP BY l.id, l.category, l.state, l.source
    HAVING bool_or(wm.direction = 'outbound')
  ),
  per_dim AS (
    SELECT 'categoria' AS dimension, category AS value, replied FROM base
    UNION ALL
    SELECT 'regiao', state, replied FROM base
    UNION ALL
    SELECT 'origem', source, replied FROM base
  )
  SELECT
    dimension, value,
    count(*) AS contacted,
    count(*) FILTER (WHERE replied) AS replied,
    ROUND(100.0 * count(*) FILTER (WHERE replied) / count(*), 1) AS reply_rate
  FROM per_dim
  GROUP BY dimension, value
  HAVING count(*) >= 3
  ORDER BY dimension, reply_rate DESC;
$$;

REVOKE ALL ON FUNCTION public.get_analytics_reply_rate(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_reply_rate(timestamptz, timestamptz, uuid) TO authenticated;
