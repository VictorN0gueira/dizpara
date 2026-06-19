-- =============================================================================
-- Migration 224: Remove sobrecarga ambígua de claim_campaign_recipients
-- Criado em: 2026-06-19
--
-- PROBLEMA: Migrations 221 e 222 criaram dois overloads com assinaturas sobrepostas:
--   - 4-param: (uuid, integer, uuid, uuid)
--   - 6-param: (uuid, integer, uuid, uuid, integer, date) com os últimos 2 DEFAULT NULL
--
-- Quando send-whatsapp chama com 4 named params, o PostgreSQL considera AMBOS
-- os overloads como candidatos (pois o 6-param aceita 4 args via DEFAULT).
-- Isso causa o erro "function claim_campaign_recipients(...) is ambiguous"
-- → send-whatsapp retorna 500 "Failed to claim recipients".
--
-- SOLUÇÃO: Dropar o overload de 4 params. O 6-param já tem DEFAULT NULL para
-- p_daily_limit e p_today, portanto aceita chamadas com apenas 4 params.
-- Nenhuma alteração no send-whatsapp é necessária.
-- =============================================================================

DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer, uuid, uuid);
