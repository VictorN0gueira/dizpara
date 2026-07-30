-- Fase 9 da auditoria completa (2026-07-30, continuação): lead_groups e
-- lead_group_members nunca foram adicionadas à publicação supabase_realtime
-- (mesmo problema que 068/332 corrigiram pra leads/pipeline_stages) —
-- criar/editar/excluir grupo ou adicionar/remover membro só aparecia pra
-- outras sessões da mesma org após reload manual, sem nenhum Realtime.

alter publication supabase_realtime add table public.lead_groups;
alter publication supabase_realtime add table public.lead_group_members;
