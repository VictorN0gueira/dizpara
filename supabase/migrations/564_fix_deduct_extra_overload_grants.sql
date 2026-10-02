-- 564_fix_deduct_extra_overload_grants.sql
--
-- Achado real, autoinduzido na migration 563 (mesma sessão, minutos depois
-- de aplicar): CREATE OR REPLACE FUNCTION com uma assinatura DIFERENTE
-- (parâmetro novo adicionado) não substitui a função existente -- cria uma
-- SOBRECARGA nova, deixando as duas versões (2 e 3 parâmetros) coexistindo.
-- Confirmado ao vivo via pg_get_function_identity_arguments: 4 linhas (2
-- por função) onde deveria haver 2.
--
-- Pior: a sobrecarga NOVA (3 parâmetros) nasceu com EXECUTE aberto pra
-- PUBLIC/anon/authenticated -- exatamente a armadilha já documentada no
-- CLAUDE.md (ALTER DEFAULT PRIVILEGES no schema public concede EXECUTE
-- automático pra essas roles em toda função nova), confirmado ao vivo via
-- has_function_privilege ANTES desta migration (todas as 4 roles = true
-- nas 2 novas sobrecargas, incluindo anon). A sobrecarga ANTIGA (2
-- parâmetros) continuava corretamente fechada (correção histórica das
-- migrations 115/470), mas ainda é chamável -- e ainda não tem a proteção
-- de idempotência da 563.
--
-- Fix: apaga as 2 sobrecargas antigas (admin-actions/index.ts será
-- atualizado no mesmo commit pra chamar só a versão de 3 parâmetros) e
-- revoga EXECUTE da nova explicitamente de PUBLIC, anon, authenticated
-- (nomeando as 3, nunca confiar em REVOKE implícito).
DROP FUNCTION IF EXISTS public.deduct_extra_leads(uuid, integer);
DROP FUNCTION IF EXISTS public.deduct_extra_ai_qualifications(uuid, integer);

REVOKE ALL ON FUNCTION public.deduct_extra_leads(uuid, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deduct_extra_ai_qualifications(uuid, integer, text) FROM PUBLIC, anon, authenticated;
