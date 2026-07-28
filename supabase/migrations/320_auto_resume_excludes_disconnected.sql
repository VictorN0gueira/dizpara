-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 6.7 da auditoria completa (2026-07-28): auto-resume-campaigns reativava
-- TODOS os chips 'paused_error' após 30min de cooldown, sem excluir os que
-- estão pausados porque a instância caiu de conexão (send-whatsapp seta
-- whatsapp_instances.status='disconnected' nos mesmos casos que marcam
-- campaign_instance_configs.status='paused_error' — ver classified.kind
-- 'instance_disconnected'/'instance_unauthorized' em send-whatsapp/index.ts).
-- Reativar um chip cuja instância nunca reconectou só faz a campanha voltar a
-- falhar imediatamente. RPC centraliza o join que o Supabase-js não faz bem
-- num UPDATE direto.
-- ═══════════════════════════════════════════════════════════════════════════════

-- campaign_instance_configs não mantinha updated_at (só created_at) — sem
-- isso o cutoff de 30min do RPC abaixo nunca teria como funcionar. Reaproveita
-- touch_updated_at(), já criada em 001_initial.sql pra outras tabelas. Precisa
-- vir ANTES da função abaixo, que referencia a coluna.
ALTER TABLE public.campaign_instance_configs
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS trg_cic_updated_at ON public.campaign_instance_configs;
CREATE TRIGGER trg_cic_updated_at
  BEFORE UPDATE ON public.campaign_instance_configs
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.reset_stale_paused_error_chips(p_cutoff timestamptz)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH updated AS (
    UPDATE public.campaign_instance_configs cic
    SET status = 'active', next_batch_at = NULL
    FROM public.whatsapp_instances wi
    WHERE cic.instance_id = wi.id
      AND cic.status = 'paused_error'
      AND cic.updated_at <= p_cutoff
      AND wi.status = 'connected'
    RETURNING cic.id
  )
  SELECT count(*)::int FROM updated;
$$;

REVOKE ALL ON FUNCTION public.reset_stale_paused_error_chips(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reset_stale_paused_error_chips(timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_stale_paused_error_chips(timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
