-- Migration 187: Índices de performance para campaigns e tabelas de configuração
--
-- Problema: a tabela campaigns nunca recebeu índice em org_id apesar de ser
-- a coluna de filtro primário em TODAS as queries da aplicação.
-- Sem índice, cada query (listagem, stats, Dashboard, detail) faz seq scan
-- na tabela inteira — impacto cresce linearmente com o número de campanhas.
--
-- Impacto observado: lentidão no Dashboard (campaigns-alltime-stats fetch
-- sem limite), na página Campanhas (paginação lenta) e no CampaignDetail.

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. campaigns(org_id) — índice base para todas as queries de campanha
-- ══════════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_campaigns_org_id
  ON public.campaigns(org_id);

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. campaigns(org_id, created_at DESC) — paginação e listagem cronológica
--    Cobre: SELECT ... FROM campaigns WHERE org_id=? ORDER BY created_at DESC LIMIT N
-- ══════════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_campaigns_org_created
  ON public.campaigns(org_id, created_at DESC);

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. campaigns(org_id, status) — stats e filtros por status
--    Cobre: Dashboard alltime stats (status, sent_count, failed_count por org)
--           e filtros de status na listagem
-- ══════════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_campaigns_org_status
  ON public.campaigns(org_id, status);

-- ══════════════════════════════════════════════════════════════════════════════
-- 4. email_configs(org_id) — queries de configuração de email e connections count
-- ══════════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_email_configs_org_id
  ON public.email_configs(org_id);

-- ══════════════════════════════════════════════════════════════════════════════
-- 5. whatsapp_instances(org_id, status) — connections count no Dashboard
--    COUNT(*) WHERE org_id=? AND status='connected'
-- ══════════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_whatsapp_instances_org_status
  ON public.whatsapp_instances(org_id, status);

-- ══════════════════════════════════════════════════════════════════════════════
-- 6. leads(org_id, is_favorite, favorited_at) — topFavorites no Dashboard
--    SELECT ... FROM leads WHERE org_id=? AND is_favorite=true ORDER BY favorited_at DESC LIMIT 5
-- ══════════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_leads_org_favorites
  ON public.leads(org_id, is_favorite, favorited_at DESC)
  WHERE is_favorite = true;
