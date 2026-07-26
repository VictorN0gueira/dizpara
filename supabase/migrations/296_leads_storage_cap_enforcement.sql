-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 5.5 passo 5 do plano de melhorias de Leads: LIGAR o enforcement da
-- capacidade da base — ponto de não-retorno do rollout faseado. Até aqui
-- (migrations 293-295) o sistema só media; a partir desta migration,
-- inserts que excedem leads_storage_cap são de fato bloqueados no Postgres
-- (não só na Edge Function) — CSV, Sheets e criação manual são INSERTs
-- diretos do browser via PostgREST sob RLS, então uma checagem só em Edge
-- Function é contornável com curl e o próprio JWT.
--
-- Requisito do plano: "Lote parcial — importar o que couber e relatar com
-- clareza, nunca rejeitar o arquivo inteiro." Um INSERT de N linhas via
-- PostgREST (.insert([...])) é UMA instrução SQL só, então um simples
-- RAISE EXCEPTION na linha 61 de um lote de 100 desfaria as 60 anteriores
-- da MESMA instrução (tudo ou nada). A saída: o trigger BEFORE INSERT FOR
-- EACH ROW, quando a linha não cabe, retorna NULL em vez de lançar
-- exceção — o Postgres simplesmente não insere aquela linha específica e
-- segue processando as próximas linhas do mesmo lote normalmente. Quem
-- chamou o insert enxerga isso comparando quantas linhas pediu vs.
-- quantas vieram de volta no RETURNING (que só traz as que passaram).
--
-- Substitui trg_count_leads_inserted (statement-level, migration 294) por
-- este trigger — check-e-incrementa na MESMA instrução UPDATE (atômico via
-- WHERE na cláusula do próprio UPDATE), pra nunca ter uma janela entre
-- "verificou que cabia" e "incrementou" onde duas linhas do mesmo lote
-- passariam pelo mesmo slot vago.
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TRIGGER IF EXISTS trg_count_leads_inserted ON public.leads;

CREATE OR REPLACE FUNCTION public._trg_enforce_and_count_leads_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed boolean;
BEGIN
  -- Nunca deveria nascer já anonimizado, mas mantém a mesma regra do
  -- recount/demais triggers por simetria: não conta pro estoque.
  IF NEW.lgpd_erased_at IS NOT NULL THEN
    RETURN NEW;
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

CREATE TRIGGER trg_enforce_and_count_leads_insert
  BEFORE INSERT ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public._trg_enforce_and_count_leads_insert();
