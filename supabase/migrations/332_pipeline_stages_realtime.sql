-- Fase 9 da auditoria completa (2026-07-30, continuação): pipeline_stages
-- nunca foi adicionada à publicação supabase_realtime (mesmo problema que
-- 068_leads_realtime_publication.sql corrigiu pra `leads`) — renomear/
-- reordenar/recolorir uma coluna do Pipeline só aparecia pra outras sessões
-- da mesma org depois do staleTime (60s) expirar, nunca em tempo real.
-- Sem esta migration, o listener novo em Pipeline.tsx ficaria inerte.

alter publication supabase_realtime add table public.pipeline_stages;
