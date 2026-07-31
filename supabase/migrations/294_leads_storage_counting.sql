-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 5.5 passos 3-4 do plano de melhorias de Leads: triggers de contagem
-- incremental do estoque de leads (leads_stored) — AINDA SEM ENFORCEMENT.
-- Só mede. O bloqueio de criação (passo 5) é uma migration separada,
-- deliberadamente depois de rodar isso em produção e comparar com a
-- recontagem completa (recount_leads_stored_all(), migration 293).
--
-- Statement-level com transition tables (mesmo padrão de
-- 171_org_activity_triggers.sql/_trg_log_leads_deleted) — count(*) por
-- statement, não por linha, pra um import de 5.000 linhas não rodar 5.000
-- UPDATEs em organizations.
-- ═══════════════════════════════════════════════════════════════════════════════

-- INSERT: todo lead novo entra contando (a menos que já nasça com
-- lgpd_erased_at preenchido, o que não deveria acontecer, mas a checagem
-- mantém a mesma regra do recount de forma simétrica).
CREATE OR REPLACE FUNCTION public._trg_count_leads_inserted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.organizations o
  SET leads_stored = leads_stored + sub.cnt
  FROM (
    SELECT org_id, count(*) AS cnt
    FROM inserted
    WHERE lgpd_erased_at IS NULL
    GROUP BY org_id
  ) sub
  WHERE o.id = sub.org_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_count_leads_inserted ON public.leads;
CREATE TRIGGER trg_count_leads_inserted
  AFTER INSERT ON public.leads
  REFERENCING NEW TABLE AS inserted
  FOR EACH STATEMENT EXECUTE FUNCTION public._trg_count_leads_inserted();

-- DELETE: só decrementa por linhas que ainda contavam (lgpd_erased_at NULL —
-- uma linha já anonimizada tinha sido decrementada na hora da anonimização,
-- decrementar de novo aqui daria drift negativo).
CREATE OR REPLACE FUNCTION public._trg_count_leads_deleted_capacity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.organizations o
  SET leads_stored = GREATEST(0, leads_stored - sub.cnt)
  FROM (
    SELECT org_id, count(*) AS cnt
    FROM deleted
    WHERE lgpd_erased_at IS NULL
    GROUP BY org_id
  ) sub
  WHERE o.id = sub.org_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_count_leads_deleted_capacity ON public.leads;
CREATE TRIGGER trg_count_leads_deleted_capacity
  AFTER DELETE ON public.leads
  REFERENCING OLD TABLE AS deleted
  FOR EACH STATEMENT EXECUTE FUNCTION public._trg_count_leads_deleted_capacity();

-- Anonimização LGPD (erase_lead_data, migration 086) é UPDATE, não DELETE —
-- a linha continua existindo, só com lgpd_erased_at preenchido. Sem este
-- trigger, o estoque nunca cairia quando um titular pede exclusão.
--
-- Ultimate Code Review Fase 0.5 (CRÍTICO): a versão original aqui combinava
-- transition tables (REFERENCING ... TABLE) com column list (AFTER UPDATE OF
-- lgpd_erased_at) no mesmo trigger — Postgres rejeita essa combinação com
-- "transition tables cannot be specified for triggers with column lists".
-- A própria migration 295 (mais adiante nesta cadeia) documenta o erro real
-- de deploy e substitui por um trigger ROW-level. Corrigido aqui, na origem,
-- para que um `supabase db reset`/ambiente novo não aborte NO MEIO deste
-- arquivo — o que também impedia o `cron.schedule('recount-leads-stored')`
-- logo abaixo de ser criado, já que a migration inteira roda numa única
-- transação. A 295 continua no repositório e permanece um no-op idempotente
-- (CREATE OR REPLACE da mesma função/trigger) — não precisa ser removida.
CREATE OR REPLACE FUNCTION public._trg_count_lead_erased()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.lgpd_erased_at IS NULL AND NEW.lgpd_erased_at IS NOT NULL THEN
    UPDATE public.organizations SET leads_stored = GREATEST(0, leads_stored - 1) WHERE id = NEW.org_id;
  ELSIF OLD.lgpd_erased_at IS NOT NULL AND NEW.lgpd_erased_at IS NULL THEN
    -- Reversão — sem caminho de código hoje, mantido por simetria/defesa.
    UPDATE public.organizations SET leads_stored = leads_stored + 1 WHERE id = NEW.org_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_count_leads_erased ON public.leads;
CREATE TRIGGER trg_count_leads_erased
  AFTER UPDATE OF lgpd_erased_at ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public._trg_count_lead_erased();

-- Cron de recontagem — reparo de drift (migração de dados fora dos triggers,
-- bug futuro, restauração de backup). Roda de madrugada, fora do horário de
-- uso real; recount_leads_stored_all() já existe desde a migration 293.
DO $cron_setup_recount$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'recount-leads-stored') THEN
    PERFORM cron.unschedule('recount-leads-stored');
  END IF;
  PERFORM cron.schedule(
    'recount-leads-stored',
    '17 3 * * *',
    'SELECT public.recount_leads_stored_all();'
  );
END
$cron_setup_recount$;
