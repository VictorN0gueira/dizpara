-- Migration 482 — Fase 8 da mega-auditoria "de cabo a rabo" (2026-09-05).
--
-- MÉDIO: whatsapp_group_campaign_stats(uuid) manteve EXECUTE residual pra
-- anon — a migration 277 revogou de PUBLIC e concedeu a authenticated, mas
-- nunca revogou de anon explicitamente (mesmo padrão sistêmico documentado
-- no CLAUDE.md: ALTER DEFAULT PRIVILEGES concede EXECUTE direto pra
-- anon/authenticated, não via o pseudo-role PUBLIC). Não é explorável hoje
-- (a função escopa por my_org_id(), que é NULL pra chamada anon — sempre
-- retorna 0 linhas), mas é um risco latente se a lógica de auth.uid() mudar,
-- e viola a própria regra do projeto de nomear anon explicitamente em todo
-- REVOKE de função sensível.

REVOKE ALL ON FUNCTION public.whatsapp_group_campaign_stats(uuid) FROM PUBLIC, anon;
