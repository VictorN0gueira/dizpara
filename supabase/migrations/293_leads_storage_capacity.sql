-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 5.1/5.2 do plano de melhorias de Leads: capacidade da BASE de leads
-- (quantos leads a org GUARDA ao mesmo tempo — nunca reseta, só libera
-- apagando leads ou fazendo upgrade). Eixo deliberadamente distinto da cota
-- existente (leads_limit/leads_used — quantos leads a org CAPTURA por ciclo,
-- reseta a cada 30 dias). Nunca usar a palavra "cota" pra este eixo novo.
--
-- Passo 1 do rollout faseado (5.5): só colunas + função de plano + backfill.
-- SEM enforcement, SEM triggers de contagem incremental ainda (isso vem nos
-- próximos passos, depois de uma auditoria de orgs já acima do teto).
-- ═══════════════════════════════════════════════════════════════════════════════

-- leads_storage_cap: NULL = ilimitado (só por ação manual de admin — nunca
-- 0 por acidente, que bloquearia geral em silêncio — fail-closed por design:
-- um valor ausente vira "sem teto aplicado", nunca "teto zero").
-- leads_stored: contador mantido por trigger (próximo passo) + recontagem
-- de cron; aqui só backfilled uma vez via recount_leads_stored_all().
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS leads_storage_cap int,
  ADD COLUMN IF NOT EXISTS leads_stored       int NOT NULL DEFAULT 0;

-- Teto por plano — mesmo padrão de whatsapp_campaign_limit_for_plan (migration 279):
-- lido do banco, nunca de parâmetro do cliente.
CREATE OR REPLACE FUNCTION public.leads_storage_cap_for_plan(p_plan text)
RETURNS int
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'basico'   THEN 2000
    WHEN 'inicial'  THEN 4500
    WHEN 'pro'      THEN 13000
    WHEN 'business' THEN 50000
    ELSE 2000
  END;
$$;

-- Sincroniza o teto automaticamente sempre que o plano é gravado (INSERT ou
-- qualquer UPDATE que toque a coluna plan — cobre de uma vez as 12+ escritas
-- de plano espalhadas por stripe-webhook/change-plan/admin-actions, sem
-- precisar tocar em nenhuma delas). "UPDATE OF plan" dispara pelo SET
-- clause conter a coluna, não pelo valor realmente mudar — por isso cobre
-- também reconfirmação do mesmo plano (ex: renovação Stripe do mesmo tier).
CREATE OR REPLACE FUNCTION public._sync_leads_storage_cap()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.leads_storage_cap := public.leads_storage_cap_for_plan(NEW.plan);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_leads_storage_cap ON public.organizations;
CREATE TRIGGER trg_sync_leads_storage_cap
  BEFORE INSERT OR UPDATE OF plan ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public._sync_leads_storage_cap();

-- Recontagem — o que conta: leads normais SIM, Radar pendente/arquivado SIM
-- (já consumiram cota de captura e ocupam infra — se não contasse, existiria
-- a burla trivial "capturar → arquivar → repetir"), leads anonimizados por
-- LGPD (lgpd_erased_at) NÃO (cobrar por uma linha que a empresa foi
-- legalmente obrigada a esvaziar cria incentivo perverso a recusar pedidos
-- de titular). Statement-level via count(*) — usa o índice leads_org_id_idx
-- já existente; chamada manual aqui só pra backfill, cron entra no próximo
-- passo do rollout.
CREATE OR REPLACE FUNCTION public.recount_leads_stored_all()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.organizations o
  SET leads_stored = COALESCE((
    SELECT count(*) FROM public.leads l
    WHERE l.org_id = o.id AND l.lgpd_erased_at IS NULL
  ), 0);
$$;

REVOKE ALL ON FUNCTION public.recount_leads_stored_all() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.recount_leads_stored_all() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recount_leads_stored_all() TO service_role;

REVOKE ALL ON FUNCTION public.leads_storage_cap_for_plan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.leads_storage_cap_for_plan(text) TO authenticated, service_role;

-- Backfill único: aplica o teto do plano atual a todas as orgs existentes
-- (a próxima seção, auditoria de orgs acima do teto, pode elevar o teto
-- individual de contas específicas antes do enforcement ser ligado).
UPDATE public.organizations
SET leads_storage_cap = public.leads_storage_cap_for_plan(plan);

-- Backfill único do contador — nenhuma escrita de leads acontece "durante"
-- esta migration, então uma chamada direta (não via cron) é segura aqui.
SELECT public.recount_leads_stored_all();
