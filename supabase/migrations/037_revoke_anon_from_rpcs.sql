-- Migration 037 — Defesa em profundidade: revoga anon de RPCs autenticadas
--
-- Auditoria final encontrou que varias RPCs SECURITY DEFINER tinham EXECUTE
-- pra anon (nao autenticado) por causa do default do Postgres + GRANTs antigos.
-- Internamente elas chamam my_org_id() que retorna null pra anon, entao
-- nao causavam dano REAL — mas defesa em profundidade > confiar na validacao
-- interna. Mais 1 camada de protecao nunca eh demais.
--
-- Mantemos EXECUTE pra authenticated nestas porque sao chamadas legitimas
-- do frontend de users logados.

-- Tag RPCs — so authenticated logado deveria mexer
revoke execute on function public.bulk_add_tags(uuid[], text[]) from anon, public;
revoke execute on function public.bulk_remove_tags(uuid[], text[]) from anon, public;
revoke execute on function public.delete_tag(text) from anon, public;
revoke execute on function public.rename_tag(text, text) from anon, public;

-- update_org_name — so user logado renomeia
revoke execute on function public.update_org_name(text) from anon, public;

-- my_org_id usado em RLS policies — POSTGRES precisa avaliar inline,
-- entao mantem PUBLIC.

-- handle_new_user, trg_recalc_lead_score, campaigns_update_counts —
-- sao trigger functions chamadas pelo proprio Postgres durante triggers.
-- Manter PUBLIC.

-- rls_auto_enable — helper interno, mas seguro pq nao recebe input de user.
-- Sem mudanca.
