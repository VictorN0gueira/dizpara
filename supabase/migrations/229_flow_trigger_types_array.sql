-- Suporte a múltiplos gatilhos por fluxo (trigger_types text[])
-- Backward-compatible: trigger_type (single) continua funcionando via sync trigger
-- Idempotente: pode ser re-executada sem erro

-- ── 1. Adicionar coluna array ─────────────────────────────────────────────────
ALTER TABLE public.flow_automations
  ADD COLUMN IF NOT EXISTS trigger_types text[];

-- ── 2. Backfill: copiar trigger_type → trigger_types para rows existentes ──────
UPDATE public.flow_automations
SET trigger_types = ARRAY[trigger_type]
WHERE trigger_type IS NOT NULL
  AND (trigger_types IS NULL OR trigger_types = '{}');

-- ── 3. GIN index para queries de containment (.contains / @>) ─────────────────
CREATE INDEX IF NOT EXISTS idx_flow_automations_trigger_types
  ON public.flow_automations USING GIN (trigger_types)
  WHERE enabled = true;

-- ── 4. Constraint: máx 5 gatilhos (duplicatas validadas na aplicação) ────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'flow_automations_trigger_types_check'
      AND conrelid = 'public.flow_automations'::regclass
  ) THEN
    ALTER TABLE public.flow_automations
      ADD CONSTRAINT flow_automations_trigger_types_check
      CHECK (trigger_types IS NULL OR array_length(trigger_types, 1) <= 5);
  END IF;
END $$;

-- ── 5. Sync trigger: trigger_types ↔ trigger_type (backward compat) ───────────
CREATE OR REPLACE FUNCTION public.sync_flow_trigger_columns()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- trigger_types fornecido → derivar trigger_type (1º elemento)
    IF NEW.trigger_types IS NOT NULL AND array_length(NEW.trigger_types, 1) > 0 THEN
      NEW.trigger_type := NEW.trigger_types[1];
    -- trigger_type fornecido (legado) → criar trigger_types
    ELSIF NEW.trigger_type IS NOT NULL THEN
      NEW.trigger_types := ARRAY[NEW.trigger_type];
    END IF;

  ELSIF TG_OP = 'UPDATE' THEN
    -- trigger_types mudou → atualizar trigger_type (1º elemento, para compat)
    IF NEW.trigger_types IS DISTINCT FROM OLD.trigger_types THEN
      NEW.trigger_type := CASE
        WHEN NEW.trigger_types IS NULL OR array_length(NEW.trigger_types, 1) = 0 THEN NULL
        ELSE NEW.trigger_types[1]
      END;
    -- trigger_type mudou via caminho legado → atualizar trigger_types
    ELSIF NEW.trigger_type IS DISTINCT FROM OLD.trigger_type THEN
      NEW.trigger_types := CASE
        WHEN NEW.trigger_type IS NULL THEN NULL
        ELSE ARRAY[NEW.trigger_type]
      END;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_flow_trigger_columns ON public.flow_automations;

CREATE TRIGGER trg_sync_flow_trigger_columns
  BEFORE INSERT OR UPDATE ON public.flow_automations
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_flow_trigger_columns();
