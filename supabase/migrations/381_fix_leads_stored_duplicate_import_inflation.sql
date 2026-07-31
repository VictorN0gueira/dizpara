-- ─────────────────────────────────────────────────────────────────────────────
-- 381: leads_stored não infla mais com reimportação de duplicatas
--
-- PROBLEMA (Ultimate Code Review, achado 7.8 — ALTO):
--   _trg_enforce_and_count_leads_insert (migration 296) é BEFORE INSERT FOR
--   EACH ROW e incrementa organizations.leads_stored ANTES de o Postgres
--   resolver o ON CONFLICT DO NOTHING do caller. importLeadsBatch.ts faz
--   .upsert(batch, { onConflict: 'org_id,source,source_id', ignoreDuplicates:
--   true }) — que só é possível por causa do índice único parcial
--   leads_org_source_dedup (migration 001, WHERE source_id IS NOT NULL).
--
--   BEFORE ROW triggers disparam para toda linha candidata, mesmo as que o
--   ON CONFLICT vai descartar depois. O incremento de leads_stored já
--   aconteceu e não é desfeito só porque a linha em si não foi inserida.
--   Reimportar o mesmo CSV 4x incrementa leads_stored 4x sem criar UM lead
--   novo — até estourar leads_storage_cap e bloquear criação de leads de
--   verdade, silenciosamente, só corrigido pelo cron de recount às 03:17.
--
-- FIX: antes de contar, checa se já existe uma linha que vai colidir com o
--   mesmo índice único (org_id, source, source_id) — se sim, a linha vai ser
--   descartada de qualquer forma, então nem conta nem tenta inserir (retorna
--   NULL, mesmo padrão já usado pro caso de capacidade esgotada).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public._trg_enforce_and_count_leads_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed boolean;
BEGIN
  IF NEW.lgpd_erased_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Fix 7.8: linha que vai ser descartada pelo ON CONFLICT (org_id, source,
  -- source_id) DO NOTHING do caller — não conta pro estoque.
  IF NEW.source_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.leads
    WHERE org_id = NEW.org_id AND source = NEW.source AND source_id = NEW.source_id
  ) THEN
    RETURN NULL;
  END IF;

  UPDATE public.organizations
  SET leads_stored = leads_stored + 1
  WHERE id = NEW.org_id
    AND (leads_storage_cap IS NULL OR leads_stored < leads_storage_cap)
  RETURNING true INTO v_allowed;

  IF v_allowed IS NOT TRUE THEN
    RETURN NULL; -- bloqueia só esta linha; o resto do lote segue normalmente
  END IF;

  RETURN NEW;
END;
$$;
