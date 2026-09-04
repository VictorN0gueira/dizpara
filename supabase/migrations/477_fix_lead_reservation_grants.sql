-- Migration 477 — Fecha um gap real na PRÓPRIA migration 469 desta manhã
-- (ledger de reservas de leads), achado na Fase 1 da mega-auditoria
-- (Billing/Stripe) por um agente ECC database-reviewer que aplicou o
-- mesmo padrão sistêmico (REVOKE FROM PUBLIC é no-op neste projeto) de
-- forma exaustiva no domínio.
--
-- settle_lead_reservation(uuid) e reclaim_stale_lead_reservations()
-- nasceram na migration 469 só com `grant execute ... to service_role` --
-- sem NENHUM revoke, nem o padrão incompleto (revoke from public sem
-- nomear anon/authenticated) que pelo menos apareceria num grep. Como
-- toda função nova no schema public já nasce com EXECUTE concedido direto
-- pra anon/authenticated (ALTER DEFAULT PRIVILEGES, causa raiz documentada
-- na migration 470), essas 2 ficaram abertas desde a criação -- confirmado
-- ao vivo: has_function_privilege('anon', ...) = true pras duas.
--
-- Isso escapou das duas rodadas de hardening já feitas hoje (470, 476)
-- porque a migration 469 foi criada ENTRE as duas (469 < 470 < 476) e os
-- nomes não bateram com os filtros de busca usados em nenhuma das
-- varreduras anteriores -- prova de que a varredura por nome/regex
-- sempre tem furo, e a auditoria por DOMÍNIO (como esta Fase 1 de
-- Billing, que puxou o fio até o ledger de leads por causa da idempotência
-- de RPC financeira) pega o que a varredura solta não pegaria.
--
-- Impacto se explorado: settle_lead_reservation(p_reservation_id) marca
-- uma reserva de qualquer org como "liquidada" sabendo o UUID (não
-- devolvido em nenhuma resposta HTTP, mas ainda assim uma RPC interna que
-- não deveria ser alcançável de fora); reclaim_stale_lead_reservations()
-- processa e devolve cota de TODAS as reservas presas de TODAS as orgs,
-- chamável por qualquer visitante anônimo -- mesmo efeito do cron, mas
-- disparável à vontade, com risco de corrida com uma captura legítima
-- ainda em andamento (double-refund de cota, dano à empresa).
--
-- Confirmado que o ÚNICO caller de settle_lead_reservation é
-- collect-leads/index.ts, sempre via serviceClient (linhas 1288 e 1390,
-- este último via refundClient = serviceClient, linha 959) -- nunca a
-- sessão do usuário. reclaim_stale_lead_reservations não tem nenhum
-- caller via Edge Function -- só é chamada pelo cron
-- dizpara-reclaim-lead-reservations via SQL direto dentro do Postgres,
-- que não passa pelo sistema de GRANT do PostgREST de forma nenhuma.
-- Revogar authenticated/anon não quebra nenhum fluxo legítimo.

REVOKE ALL ON FUNCTION public.settle_lead_reservation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_lead_reservation(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.reclaim_stale_lead_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reclaim_stale_lead_reservations() TO service_role;
