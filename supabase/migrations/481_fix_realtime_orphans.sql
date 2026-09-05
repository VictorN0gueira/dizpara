-- Migration 481 — Fase 7 da mega-auditoria "de cabo a rabo" (2026-09-05):
-- consolidação de Realtime órfão (transversal).
--
-- Cruzamento de TODAS as 23 tabelas da publicação supabase_realtime contra
-- todo `.channel()`/`postgres_changes` real do frontend: nenhuma tabela
-- publicada está sem listener algum (sem achado nessa direção). Mas o
-- inverso apareceu: 5 listeners no frontend assinam tabelas que NUNCA
-- estiveram na publicação — 100% inertes, silenciosamente, desde que foram
-- escritos:
--
--   - CampaignPipelineHealthPanel.tsx:39  → table: 'triggers'
--   - CampaignDetail.tsx:331              → table: 'campaign_instance_configs'
--   - Forms.tsx:116                       → table: 'capture_forms'
--   - Forms.tsx:123                       → table: 'form_submissions' (NÃO EXISTE
--     como tabela — to_regclass('public.form_submissions') retorna NULL;
--     removido no código, não é adicionado aqui — ver commit da Fase 7)
--   - Radar.tsx:406                       → table: 'radar_monitors'
--
-- As 4 tabelas reais (todas com RLS habilitada e org-scoped, confirmado ao
-- vivo antes desta migration: capture_forms/radar_monitors via org_id direto
-- ou join em profiles, triggers via my_org_id(), campaign_instance_configs
-- via join em campaigns) são adicionadas à publicação — o self-hosted já
-- respeita RLS nas mensagens de postgres_changes, mesmo padrão já usado
-- pelas 23 tabelas já publicadas.

ALTER PUBLICATION supabase_realtime ADD TABLE public.capture_forms;
ALTER PUBLICATION supabase_realtime ADD TABLE public.radar_monitors;
ALTER PUBLICATION supabase_realtime ADD TABLE public.triggers;
ALTER PUBLICATION supabase_realtime ADD TABLE public.campaign_instance_configs;
