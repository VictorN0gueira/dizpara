-- Migration 476 — Segunda rodada de varredura ampla do padrão "REVOKE FROM
-- PUBLIC é no-op neste projeto" (ver CLAUDE.md), pedida pelo usuário depois
-- de fechar leads/Radar (migration 470) e campanhas (migration 474). Um
-- grep amplo achou 137 ocorrências de `revoke ... from public` sem nomear
-- anon/authenticated em todas as migrations; uma varredura ao vivo via
-- has_function_privilege('anon', ...) contra TODAS as funções SECURITY
-- DEFINER do schema public, filtrando por nomes sensíveis (quota, deduct,
-- release, claim, delete, admin, etc.), confirmou 20 funções realmente
-- executáveis por anon hoje. Desta lista, as 12 abaixo têm impacto real
-- (fraude financeira, deleção de segredo do sistema inteiro, vazamento de
-- dado cross-org, ou sabotagem de cota de outra org) -- as demais (ex:
-- erase_lead_data, revoke_lead_consent, remove_lead_tag_atomic) já
-- verificam internamente que (lead_id, org_id) formam um par existente,
-- o que na prática já impede abuso cross-org sem precisar de um UUID de
-- outra org vazado por outro canal -- ficam fora desta migration.
--
-- Confirmado que TODOS os 12 alvos abaixo são chamados exclusivamente por
-- clients service_role (grep completo em supabase/functions/**, nenhum
-- client de sessão de usuário encontrado) -- revogar authenticated/anon
-- não quebra nenhum fluxo legítimo, mesma checagem que evitou repetir a
-- regressão do check_subscription_active (migration 473).
--
-- Achados mais graves confirmados por leitura do corpo:
--   • add_extra_ai_qualifications / deduct_extra_ai_qualifications /
--     refund_ai_quota: nenhuma checagem de que o chamador é dono de
--     p_org_id -- qualquer conta (até anon) podia creditar/debitar/
--     reembolsar cota de IA de QUALQUER organização à vontade.
--   • delete_ai_vault_secret: `DELETE FROM vault.secrets WHERE id =
--     p_secret_id` sem NENHUMA checagem -- o maior raio de explosão desta
--     rodada, já que Vault guarda segredos do SISTEMA INTEIRO (chaves de
--     IA, SMTP, Evolution), não só de uma org.
--   • claim_pending_flow_runs / claim_scheduled_triggers: sem filtro de
--     org, devolvem as linhas completas de flow_automation_runs/triggers
--     de TODAS as orgs pra quem chamar -- vazamento cross-org + rouba a
--     fila de processamento real (marca como 'running'/claimed sem nunca
--     processar de verdade), travando automações de todo mundo.
--   • claim_refund_slot: aceita fingerprint/e-mail/IP arbitrários,
--     permitindo manipular o próprio sistema anti-abuso de reembolso.
--   • consume_interactive_quota: sem filtro de org, permite esgotar a
--     cota diária de mensagens interativas de QUALQUER instância WhatsApp
--     de QUALQUER outra org (sabotagem, não ganho financeiro).
--
-- Achados MENORES confirmados como historicamente já "quase corrigidos"
-- pela MESMA razão sistêmica -- prova de que o padrão se repete até em
-- correções anteriores dedicadas:
--   • leads_in_purge_bucket: uma auditoria de 2026-07-28 (migration 312)
--     já tinha revogado authenticated, mas nunca tocou anon (que nunca
--     passou por PUBLIC pra começo de conversa) -- ficou parcialmente
--     aberta por 2+ meses.
--   • discard_inactive_email_leads / discard_inactive_whatsapp_leads:
--     as migrations originais (089/090/096) já tentaram `revoke all from
--     public` + `grant to service_role`, mas sem nomear anon/authenticated
--     explicitamente -- nunca funcionou de verdade.
--   • auto_suspend_overdue_orgs: a migration original (253) nem tentou
--     revogar nada, só adicionou `grant to service_role` em cima do
--     default já aberto.
--   • check_interactive_quota: mesmo padrão de discard_inactive_*.

REVOKE ALL ON FUNCTION public.add_extra_ai_qualifications(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_extra_ai_qualifications(uuid, integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.deduct_extra_ai_qualifications(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_extra_ai_qualifications(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.refund_ai_quota(uuid, numeric, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_ai_quota(uuid, numeric, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.delete_ai_vault_secret(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_ai_vault_secret(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.claim_pending_flow_runs(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pending_flow_runs(integer) TO service_role;

REVOKE ALL ON FUNCTION public.claim_scheduled_triggers(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_scheduled_triggers(integer) TO service_role;

REVOKE ALL ON FUNCTION public.claim_refund_slot(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_refund_slot(uuid, text, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.consume_interactive_quota(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_interactive_quota(uuid, date) TO service_role;

REVOKE ALL ON FUNCTION public.check_interactive_quota(uuid, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_interactive_quota(uuid, date, integer) TO service_role;

REVOKE ALL ON FUNCTION public.discard_inactive_email_leads() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discard_inactive_email_leads() TO service_role;

REVOKE ALL ON FUNCTION public.discard_inactive_whatsapp_leads() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discard_inactive_whatsapp_leads() TO service_role;

REVOKE ALL ON FUNCTION public.auto_suspend_overdue_orgs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_suspend_overdue_orgs() TO service_role;

REVOKE ALL ON FUNCTION public.leads_in_purge_bucket(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.leads_in_purge_bucket(uuid, text) TO service_role;
