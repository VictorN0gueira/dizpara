-- Incidente real reportado pelo usuário (2026-08-02): botão "Recontar" em
-- AdminOrgDetail retornava 500 "UPDATE requires a WHERE clause" (código
-- Postgres 21000) sempre que chamado via admin-actions (RPC pelo PostgREST).
--
-- Causa raiz: recount_leads_stored_all() (migration 293) é LANGUAGE sql —
-- o PostgREST consegue "olhar dentro" do corpo de funções SQL simples (pode
-- inlinear a query) e, ao detectar um UPDATE sem WHERE, recusa a chamada
-- como proteção padrão contra mutação em massa acidental — mesmo sendo
-- intencional aqui (recontar leads_stored de TODAS as orgs de uma vez).
-- Chamar a função direto via psql (bypassa o PostgREST) sempre funcionou,
-- por isso o bug nunca apareceu em teste manual no banco, só pelo botão.
--
-- Fix: converte para LANGUAGE plpgsql — o PostgREST não inspeciona o corpo
-- de funções plpgsql (são opacas pra ele), então a chamada passa normalmente.
-- Mesmo corpo/lógica de antes, sem nenhuma outra mudança.

CREATE OR REPLACE FUNCTION public.recount_leads_stored_all()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.organizations o
  SET leads_stored = COALESCE((
    SELECT count(*) FROM public.leads l
    WHERE l.org_id = o.id AND l.lgpd_erased_at IS NULL
  ), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.recount_leads_stored_all() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.recount_leads_stored_all() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recount_leads_stored_all() TO service_role;
