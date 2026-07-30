-- Fase 9 da auditoria completa (2026-07-30, continuação): lead_groups não
-- tinha unique(org_id, name) — permitia grupos duplicados (mesmo nome),
-- confundindo a seleção em CampaignCreateModal/AddLeadsDialog. Case-
-- insensitive (lower(name)) pra pegar "Clientes VIP" vs "clientes vip"
-- como o mesmo grupo. Confirmado em produção antes de aplicar: zero
-- duplicatas existentes (org_id, lower(name)) — migration não falha.

CREATE UNIQUE INDEX IF NOT EXISTS lead_groups_org_lower_name_key
  ON public.lead_groups (org_id, lower(name));
