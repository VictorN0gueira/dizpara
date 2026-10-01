-- Migration 551: rastreia SE uma chamada de IA usou ferramentas (Plano 2/3).
-- Semântica: NULL = chamada fora do modo ferramentas (todo usage_site que
-- não é a qualificação reativa, e a qualificação com o toggle desligado);
-- '{}' = modo ferramentas mas o modelo não chamou nenhuma; não-vazio = nomes
-- das tools executadas. Custo em si continua automático (cost_usd, migration 464).
ALTER TABLE public.ai_usage_log ADD COLUMN IF NOT EXISTS tools_called text[];

-- Achado MEDIUM da review (Task 22): admin_ai_tools_usage() filtra por
-- usage_site em 2 varreduras independentes da mesma janela de tempo (query
-- principal + subquery lateral de per_tool) -- os índices existentes
-- (migration 464) cobrem created_at/org_id, nenhum cobre usage_site. A
-- tabela loga TODA chamada de IA da plataforma (7 usage_site diferentes) e
-- só cresce; sem este índice, o planner precisa de um Filter residual numa
-- janela cada vez maior pra achar as linhas de trigger_processor_ai_qualify.
CREATE INDEX IF NOT EXISTS idx_ai_usage_log_usage_site_created
  ON public.ai_usage_log (usage_site, created_at DESC);

-- RPC NOVA em vez de alterar admin_ai_usage(): mudar o RETURNS TABLE de uma
-- função viva exige DROP FUNCTION + recriar (CREATE OR REPLACE não troca
-- tipo de retorno) -- risco gratuito de "lógica perdida" (CLAUDE.md) numa
-- função que já teve correção própria (migration 490). Mesmo padrão de
-- guard: SECURITY DEFINER + is_platform_admin() + GRANT a authenticated.
CREATE OR REPLACE FUNCTION public.admin_ai_tools_usage(p_days integer DEFAULT 30)
RETURNS TABLE (
  qualify_calls bigint,
  tool_mode_calls bigint,
  calls_with_tools bigint,
  tool_mode_cost_usd numeric,
  calls_with_tools_cost_usd numeric,
  per_tool jsonb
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
    COUNT(*),
    COUNT(*) FILTER (WHERE l.tools_called IS NOT NULL),
    COUNT(*) FILTER (WHERE cardinality(l.tools_called) > 0),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.tools_called IS NOT NULL), 0),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE cardinality(l.tools_called) > 0), 0),
    (
      SELECT jsonb_agg(jsonb_build_object('tool', t.tool, 'calls', t.calls) ORDER BY t.calls DESC)
      FROM (
        SELECT u.tool, COUNT(*) AS calls
        FROM public.ai_usage_log sub
        CROSS JOIN LATERAL unnest(sub.tools_called) AS u(tool)
        WHERE sub.usage_site = 'trigger_processor_ai_qualify'
          AND sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY u.tool
      ) t
    )
  FROM public.ai_usage_log l
  WHERE l.usage_site = 'trigger_processor_ai_qualify'
    AND l.created_at > now() - (p_days || ' days')::interval;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_ai_tools_usage(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_ai_tools_usage(integer) TO authenticated;
