-- ═══════════════════════════════════════════════════════════════════════════════
-- Fix da migration 294: Postgres não permite "transition tables" combinadas
-- com "column lists" no mesmo trigger (AFTER UPDATE OF col ... REFERENCING
-- ... TABLE) — erro real na hora do deploy: "transition tables cannot be
-- specified for triggers with column lists". trg_count_leads_inserted e
-- trg_count_leads_deleted_capacity foram criados normalmente (não usam
-- column list); só trg_count_leads_erased falhou.
--
-- Correção: trigger ROW-LEVEL (sem transition table) pra este caso —
-- anonimização LGPD é sempre um evento raro/linha-a-linha
-- (erase_lead_data, migration 086, processa 1 lead por chamada), então o
-- ganho de performance de statement-level não se aplica aqui como se
-- aplica em INSERT/DELETE (onde um import de 5.000 linhas é o caso real
-- a evitar).
-- ═══════════════════════════════════════════════════════════════════════════════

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
