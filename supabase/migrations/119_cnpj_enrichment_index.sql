-- Índice para busca/filtro por CNPJ (busca por leads da mesma empresa)
CREATE INDEX IF NOT EXISTS leads_cnpj_idx ON leads (org_id, cnpj)
WHERE cnpj IS NOT NULL;
