-- Migration 537 — tarifa real da categoria SERVICE (mensagem de
-- atendimento/resposta livre) a partir de 1º/out/2026, quando a Meta acaba
-- com a gratuidade que existia desde nov/2024 (ver CLAUDE.md e
-- docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md pro
-- contexto completo da mudança).
--
-- NÃO apaga nem sobrescreve a linha antiga (SERVICE/BR/0.000000,
-- effective_from 2026-09-21) -- resolvePriceUsd() em
-- _shared/whatsapp/usage-log.ts:70-86 já escolhe a linha de
-- effective_from mais recente <= hoje, então basta inserir a linha nova
-- pra ela passar a valer a partir de 1º/out sem quebrar o histórico já
-- gravado em whatsapp_official_usage_log com o preço antigo (0).
--
-- Valor: mesma tarifa de UTILITY/BR já cadastrada (0.008000 USD) -- fonte:
-- documentação de terceiro especializado confirma que "a tarifa de
-- mensagem de serviço é igual à tarifa de template UTILITY do mercado".
-- CONFIRMAR contra o rate card real (CSV/PDF) baixado do WhatsApp Manager
-- antes de aplicar em produção -- ver Task A1 do plano.
INSERT INTO public.whatsapp_conversation_prices (country, category, price_usd, effective_from, source)
VALUES ('BR', 'SERVICE', 0.008000, '2026-10-01', 'meta_pricing_change_2026_10_01')
ON CONFLICT (country, category, effective_from) DO NOTHING;
