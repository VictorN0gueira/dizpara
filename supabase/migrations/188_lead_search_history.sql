-- Migration 188 — Histórico de buscas de leads
--
-- Armazena as últimas buscas do usuário para reutilização rápida no modal
-- "Buscar leads". Ao clicar numa entrada, todos os campos são preenchidos
-- automaticamente — evita redigitar quando só muda um elemento da pesquisa.
--
-- Design:
--   · Escopo por user_id (cada usuário vê seu próprio histórico)
--   · org_id para cascade delete quando a org for removida
--   · UNIQUE (org_id, user_id, query, location) → upsert atualiza searched_at
--     em vez de duplicar, empurrando a entrada para o topo
--   · Cron diário às 3h UTC remove entradas com > 7 dias

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. Tabela
-- ══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.lead_search_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES auth.users(id)           ON DELETE CASCADE,
  query        text NOT NULL,
  location     text NOT NULL,
  max_results  integer NOT NULL DEFAULT 50,
  searched_at  timestamptz NOT NULL DEFAULT now(),

  -- Evita duplicatas: mesma busca (query+location) por usuário → upsert atualiza searched_at
  CONSTRAINT lead_search_history_unique UNIQUE (org_id, user_id, query, location)
);

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. Índices
-- ══════════════════════════════════════════════════════════════════════════════
-- Busca ordenada por recente, filtrada por user:
CREATE INDEX IF NOT EXISTS idx_lead_search_history_user
  ON public.lead_search_history (org_id, user_id, searched_at DESC);

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. RLS
-- ══════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.lead_search_history ENABLE ROW LEVEL SECURITY;

-- Usuário vê somente seu próprio histórico
CREATE POLICY "lead_search_history_select" ON public.lead_search_history
  FOR SELECT USING (user_id = auth.uid());

-- Usuário insere somente para si mesmo (org_id validado via profile)
CREATE POLICY "lead_search_history_insert" ON public.lead_search_history
  FOR INSERT WITH CHECK (
    user_id = auth.uid()
    AND org_id IN (
      SELECT org_id FROM public.profiles WHERE id = auth.uid()
    )
  );

-- Usuário pode atualizar somente seus registros (para o upsert atualizar searched_at)
CREATE POLICY "lead_search_history_update" ON public.lead_search_history
  FOR UPDATE USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Usuário pode deletar somente seus registros
CREATE POLICY "lead_search_history_delete" ON public.lead_search_history
  FOR DELETE USING (user_id = auth.uid());

-- ══════════════════════════════════════════════════════════════════════════════
-- 4. Cron — limpa entradas com mais de 7 dias (roda todo dia às 03:00 UTC)
-- ══════════════════════════════════════════════════════════════════════════════
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-lead-search-history') THEN
    PERFORM cron.unschedule('cleanup-lead-search-history');
  END IF;
  PERFORM cron.schedule(
    'cleanup-lead-search-history',
    '0 3 * * *',
    $$DELETE FROM public.lead_search_history WHERE searched_at < NOW() - INTERVAL '7 days'$$
  );
END
$cron_setup$;
