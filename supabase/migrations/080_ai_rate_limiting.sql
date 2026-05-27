-- Migration 080: Rate limiting de chamadas de IA por org/dia.
--
-- Sem esse limite, uma org com instância WhatsApp pública recebendo flood de
-- mensagens poderia disparar centenas de chamadas por hora à OpenAI, gerando
-- bill shock no cartão do operador. O limite de 500/dia é generoso para uso
-- legítimo (uma org típica recebe <<50 leads/dia) mas bloqueia ataques.

CREATE TABLE IF NOT EXISTS public.ai_daily_quota (
  org_id  UUID    NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  date    DATE    NOT NULL,
  count   INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT ai_daily_quota_pkey PRIMARY KEY (org_id, date)
);

-- Sem RLS pública — acesso apenas via service_role através da função abaixo.
ALTER TABLE public.ai_daily_quota DISABLE ROW LEVEL SECURITY;

-- Incrementa o contador de forma atômica e retorna true se ainda está dentro
-- do limite, false se o limite foi atingido.
-- Retorna false sem incrementar se o limite já está estourado.
CREATE OR REPLACE FUNCTION public.increment_ai_quota(
  p_org_id UUID,
  p_limit  INTEGER DEFAULT 500
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  INSERT INTO ai_daily_quota (org_id, date, count)
    VALUES (p_org_id, CURRENT_DATE, 1)
    ON CONFLICT (org_id, date) DO UPDATE
      SET count = ai_daily_quota.count + 1
    RETURNING count INTO v_count;

  RETURN v_count <= p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_ai_quota(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_ai_quota(UUID, INTEGER) TO service_role;

-- Limpa entradas com mais de 7 dias (cron diário em 04:00 UTC)
DO $$
BEGIN
  PERFORM cron.unschedule('dizpara-ai-quota-cleanup');
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

SELECT cron.schedule(
  'dizpara-ai-quota-cleanup',
  '0 4 * * *',
  $$ DELETE FROM public.ai_daily_quota WHERE date < CURRENT_DATE - 7; $$
);
