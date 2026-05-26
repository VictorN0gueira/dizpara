-- Migration 064: Renomeia status 'convertido' → 'qualificado'
--
-- Motivo: "Convertido" implica venda fechada (ambíguo). "Qualificado" expressa
-- corretamente que o lead demonstrou interesse real — a qualificação continua
-- sendo intencional (arrastar o card ou regra explícita do usuário), nunca
-- disparada por qualquer resposta automática de bot/IVR.

-- 1. Remove a constraint antiga (Postgres não suporta ALTER CHECK in-place)
ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_status_check,
  DROP CONSTRAINT IF EXISTS leads_status_check1;

-- Garante que qualquer nome de constraint existente seja removido
DO $$
DECLARE
  c TEXT;
BEGIN
  FOR c IN
    SELECT constraint_name
      FROM information_schema.table_constraints
     WHERE table_name = 'leads'
       AND constraint_type = 'CHECK'
       AND constraint_name ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.leads DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

-- 2. Migra dados existentes
UPDATE public.leads SET status = 'qualificado' WHERE status = 'convertido';

-- 3. Adiciona nova constraint com os 4 valores corretos
ALTER TABLE public.leads
  ADD CONSTRAINT leads_status_check
    CHECK (status IN ('novo', 'em_contato', 'qualificado', 'descartado'));

-- 4. Atualiza pipeline_stages (tabela de display — label + chave)
-- 4a. Remove constraint de pipeline_stages também
DO $$
DECLARE
  c TEXT;
BEGIN
  FOR c IN
    SELECT constraint_name
      FROM information_schema.table_constraints
     WHERE table_name = 'pipeline_stages'
       AND constraint_type = 'CHECK'
       AND constraint_name ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.pipeline_stages DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

-- 4b. Migra dados
UPDATE public.pipeline_stages
   SET status = 'qualificado', label = 'Qualificado'
 WHERE status = 'convertido';

-- 4c. Nova constraint
ALTER TABLE public.pipeline_stages
  ADD CONSTRAINT pipeline_stages_status_check
    CHECK (status IN ('novo', 'em_contato', 'qualificado', 'descartado'));

-- 4d. Atualiza a função do trigger para novas orgs
CREATE OR REPLACE FUNCTION public.insert_default_pipeline_stages()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pipeline_stages (org_id, status, label, color, position) VALUES
    (NEW.id, 'novo',        'Novo',        '#09C0E0', 0),
    (NEW.id, 'em_contato',  'Em Contato',  '#008BFE', 1),
    (NEW.id, 'qualificado', 'Qualificado', '#22c55e', 2),
    (NEW.id, 'descartado',  'Descartado',  '#a1a1aa', 3)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

-- 5. Atualiza triggers: conditions e actions que referenciam 'convertido'
UPDATE public.triggers
   SET conditions = replace(conditions::text, '"convertido"', '"qualificado"')::jsonb
 WHERE conditions::text ILIKE '%convertido%';

UPDATE public.triggers
   SET actions = replace(actions::text, '"convertido"', '"qualificado"')::jsonb
 WHERE actions::text ILIKE '%convertido%';

UPDATE public.triggers
   SET action_payload = replace(action_payload::text, '"convertido"', '"qualificado"')::jsonb
 WHERE action_payload::text ILIKE '%convertido%';

-- 6. Atualiza o nome do trigger padrão de "Convertido" para "Qualificado"
UPDATE public.triggers
   SET name = '✅ Qualificado — fechar negócio'
 WHERE name = '✅ Convertido — fechar negócio';
