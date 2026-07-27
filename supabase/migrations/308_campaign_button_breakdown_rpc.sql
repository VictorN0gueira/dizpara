-- =============================================================================
-- Migration 308: RPCs de métrica de clique (Fase 8 da feature de interativas)
--
-- Pré-requisito de lançamento (decisão do usuário) — mandar botão sem saber
-- quem clicou é pior que não ter botão. Duas RPCs, mesmo padrão de
-- 265_campaign_error_breakdown_rpc.sql (GROUP BY real no banco, SECURITY
-- DEFINER + join em campaigns pra aplicar my_org_id() sem depender de RLS
-- direta em campaign_button_events):
--
--   campaign_interactive_summary — os 3 números do topo do card:
--     quantas mensagens interativas foram enviadas, quantas degradaram pra
--     texto (NÃO é falha — por isso um contador separado, nunca dentro de
--     campaign_error_breakdown, que só olha status='falhou'), e quantos
--     cliques únicos chegaram.
--
--   campaign_button_breakdown — "Confirmar 41 · Cancelar 12 · Talvez 8",
--     de onde a intenção declarada aparece.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.campaign_interactive_summary(p_campaign_id uuid)
RETURNS TABLE(sent_count bigint, degraded_count bigint, clicked_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COUNT(*) FILTER (WHERE cr.interactive_kind IS NOT NULL) AS sent_count,
    COUNT(*) FILTER (WHERE cr.interactive_degraded) AS degraded_count,
    (
      SELECT COUNT(DISTINCT cbe.recipient_id)
      FROM public.campaign_button_events cbe
      WHERE cbe.campaign_id = p_campaign_id
    ) AS clicked_count
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE cr.campaign_id = p_campaign_id
    AND c.org_id = public.my_org_id();
$$;

CREATE OR REPLACE FUNCTION public.campaign_button_breakdown(p_campaign_id uuid)
RETURNS TABLE(button_label text, declared_intent text, count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    cbe.button_label,
    cbe.declared_intent,
    COUNT(*) AS count
  FROM public.campaign_button_events cbe
  JOIN public.campaigns c ON c.id = cbe.campaign_id
  WHERE cbe.campaign_id = p_campaign_id
    AND c.org_id = public.my_org_id()
  GROUP BY cbe.button_label, cbe.declared_intent
  ORDER BY count DESC;
$$;

REVOKE ALL ON FUNCTION public.campaign_interactive_summary(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campaign_button_breakdown(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_interactive_summary(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.campaign_button_breakdown(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
