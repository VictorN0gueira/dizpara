-- Achado real do dono testando ao vivo em produção (2026-10-02): cliques
-- repetidos em "Adicionar estágio" sem renomear o anterior criavam várias
-- colunas idênticas ("Novo estágio" x N) -- confuso pro usuário e, segundo
-- o dono, pode confundir a IA (Plano 2/3, ai_pipeline_stage_rules), que lê
-- os labels dos estágios pra decidir pra onde mover um lead.
--
-- Índice único parcial (só considera estágios não-excluídos) em
-- (org_id, lower(trim(label))) -- impede duas colunas ativas com o mesmo
-- nome (case/espaço-insensitive) na mesma org, incluindo corrida entre
-- duas abas/sessões. Confirmado ao vivo antes de aplicar: nenhuma org
-- existente tem labels ativos duplicados hoje (zero linhas na varredura),
-- então a migration não quebra em produção.
CREATE UNIQUE INDEX pipeline_stages_org_label_unique_active
  ON public.pipeline_stages (org_id, lower(trim(label)))
  WHERE deleted_at IS NULL;
