-- Migration 058: Pipeline Stages
-- Permite personalizar labels e cores das colunas do Kanban por org
-- sem afetar leads.status que é a fonte da verdade das automações

CREATE TABLE IF NOT EXISTS pipeline_stages (
  org_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status   TEXT NOT NULL CHECK (status IN ('novo','em_contato','convertido','descartado')),
  label    TEXT NOT NULL,
  color    TEXT NOT NULL DEFAULT '#09C0E0',
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, status)
);

ALTER TABLE pipeline_stages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org_pipeline_stages"
  ON pipeline_stages FOR ALL
  USING (org_id = my_org_id());

-- Inserir valores padrão para todas as orgs existentes
INSERT INTO pipeline_stages (org_id, status, label, color, position)
SELECT id, 'novo',        'Novo',       '#09C0E0', 0 FROM organizations
UNION ALL
SELECT id, 'em_contato',  'Em Contato', '#008BFE', 1 FROM organizations
UNION ALL
SELECT id, 'convertido',  'Convertido', '#22c55e', 2 FROM organizations
UNION ALL
SELECT id, 'descartado',  'Descartado', '#a1a1aa', 3 FROM organizations
ON CONFLICT (org_id, status) DO NOTHING;

-- Trigger: inserir stages padrão automaticamente para novas orgs
CREATE OR REPLACE FUNCTION insert_default_pipeline_stages()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pipeline_stages (org_id, status, label, color, position) VALUES
    (NEW.id, 'novo',        'Novo',       '#09C0E0', 0),
    (NEW.id, 'em_contato',  'Em Contato', '#008BFE', 1),
    (NEW.id, 'convertido',  'Convertido', '#22c55e', 2),
    (NEW.id, 'descartado',  'Descartado', '#a1a1aa', 3)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_org_created_pipeline_stages ON organizations;
CREATE TRIGGER on_org_created_pipeline_stages
  AFTER INSERT ON organizations
  FOR EACH ROW EXECUTE FUNCTION insert_default_pipeline_stages();
