-- Migration 464 — monitoramento de custo de IA usando chaves PRÓPRIAS da
-- plataforma (OPENAI_API_KEY). Fora de escopo: nó "Agente de IA" dos fluxos
-- (usa credencial da própria org via Vault, não é gasto nosso) e o caminho
-- Claude em generate-message (ANTHROPIC_API_KEY configurada mas o frontend
-- nunca envia model='claude' — código morto). Ver
-- docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md.
--
-- Mesmo padrão de places_api_usage_log (migration 433): log granular por
-- chamada, não contador agregado — permite tendência diária e investigar
-- retroativamente qual chamada pesou mais. cost_usd é calculado NO MOMENTO
-- DA CHAMADA (no código da Edge Function, não recalculado aqui depois) —
-- é o jeito certo de registrar gasto real: se o preço da OpenAI mudar
-- amanhã, o histórico continua refletindo o que foi pago de fato.
CREATE TABLE public.ai_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  usage_site text NOT NULL CHECK (usage_site IN (
    'qualify_leads_manual', 'classify_lead_responses', 'trigger_processor_ai_qualify',
    'generate_blog_post', 'generate_message', 'places_cache_embedding', 'whatsapp_audio_transcription'
  )),
  provider text NOT NULL,
  model text NOT NULL,
  input_tokens integer,
  output_tokens integer,
  audio_seconds real,
  cost_usd numeric(14,8) NOT NULL DEFAULT 0,
  cost_known boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_usage_log_created ON public.ai_usage_log (created_at DESC);
CREATE INDEX idx_ai_usage_log_org ON public.ai_usage_log (org_id, created_at DESC);

ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_ai_usage" ON public.ai_usage_log
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.ai_usage_log FROM anon, authenticated;
GRANT SELECT ON public.ai_usage_log TO authenticated; -- gated pela RLS acima
GRANT INSERT ON public.ai_usage_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.ai_usage_log;

-- ── admin_ai_usage() ──────────────────────────────────────────────────────
-- Mesmo padrão de admin_places_api_usage (migration 433): SECURITY DEFINER
-- + guard interno de is_platform_admin(), GRANT a "authenticated" (chamado
-- direto do frontend com o JWT do usuário logado, não service_role).
CREATE OR REPLACE FUNCTION public.admin_ai_usage(p_days int DEFAULT 30)
RETURNS TABLE (
  total_cost_usd numeric,
  total_calls bigint,
  calls_unknown_price bigint,
  per_site jsonb,
  per_org jsonb,
  daily_trend jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(l.cost_usd), 0),
    COUNT(*),
    COUNT(*) FILTER (WHERE NOT l.cost_known),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'usage_site', s.usage_site, 'calls', s.calls, 'cost_usd', s.cost_usd
      ) ORDER BY s.cost_usd DESC)
      FROM (
        SELECT sub.usage_site, COUNT(*) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY sub.usage_site
      ) s
    ) AS per_site,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id, 'org_name', o.org_name, 'calls', o.calls, 'cost_usd', o.cost_usd
      ) ORDER BY o.cost_usd DESC)
      FROM (
        SELECT org.id AS org_id, org.name AS org_name, COUNT(sub.id) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object('date', d.date, 'cost_usd', d.cost_usd) ORDER BY d.date)
      FROM (
        SELECT DATE(sub.created_at) AS date, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.ai_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_ai_usage(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_ai_usage(int) TO authenticated;
