-- Migration 547: Validação dinâmica de leads.status (trigger, não FK)
--
-- Depende da 546 (colunas is_system/deleted_at em pipeline_stages) -- deve
-- rodar depois dela.
--
-- Por que trigger e não FK composta (org_id,status) -> pipeline_stages:
-- 1. Exigiria que TODA org tivesse linha física para cada status usado --
--    uma FK não distingue "status de sistema sem precisar de linha" de
--    "status inválido", e orgs que escapassem do backfill da 546 quebrariam
--    todo INSERT/UPDATE de lead.
-- 2. 'vendido' é status de sistema válido mas deliberadamente NÃO tem linha
--    semeada por padrão (ver 546) -- uma FK rejeitaria todo lead vendido.
-- 3. FK não expressa "estágio ativo" (deleted_at IS NULL) sem uma UNIQUE
--    parcial adicional, e ON DELETE RESTRICT/CASCADE ou bloqueia o delete de
--    forma pouco informativa ou arrisca apagar leads -- a Tarefa 1.3 (RPC de
--    delete com realocação) já resolve isso de forma controlada.
--
-- Anti-órfão: todo lead existente hoje está nas 4 âncoras clássicas
-- (novo/em_contato/qualificado/descartado) -- confirmado pelo CHECK vigente
-- antes desta migration -- então o allowlist de sistema abaixo cobre 100%
-- dos leads atuais; nenhum UPDATE de backfill é necessário aqui.

-- Achado HIGH de revisão (2026-10-01, antes de qualquer deploy): corrida
-- real (TOCTOU) entre esta validação e o RPC delete_pipeline_stage (548).
-- O `FOR UPDATE` que a RPC usa pra travar a linha do estágio NÃO bloqueia
-- uma leitura simples de outra sessão (lock de escrita não afeta SELECT
-- puro) -- um UPDATE leads.status concorrente, rodando o EXISTS abaixo sem
-- lock nenhum, enxergava `deleted_at IS NULL` (snapshot antes do commit da
-- exclusão) e deixava passar; o lead ficava então apontando pra um estágio
-- já soft-deletado -- órfão, invisível em qualquer coluna, sem erro algum.
-- Fix: `FOR SHARE` dentro do EXISTS É bloqueado por um `FOR UPDATE`
-- concorrente na MESMA linha -- o UPDATE leads espera a exclusão
-- commitar/der rollback, e só então revalida contra o estado real.
CREATE OR REPLACE FUNCTION public.validate_lead_status()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Estágios de sistema são sempre válidos, com ou sem linha física em
  -- pipeline_stages (ver motivo 1/2 acima) -- barato, sem round-trip.
  IF NEW.status IN ('novo', 'em_contato', 'qualificado', 'descartado', 'vendido') THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pipeline_stages
    WHERE org_id = NEW.org_id AND status = NEW.status AND deleted_at IS NULL
    FOR SHARE
  ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'status de lead inválido: "%" não é um estágio de sistema nem um estágio ativo da organização', NEW.status
    USING ERRCODE = 'check_violation';
END;
$$ SET search_path = public;

DROP TRIGGER IF EXISTS validate_lead_status_trigger ON public.leads;
CREATE TRIGGER validate_lead_status_trigger
  BEFORE INSERT OR UPDATE OF status ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.validate_lead_status();

-- Relaxa o CHECK fixo de leads.status -- a validação de verdade agora é o
-- trigger acima (org-aware). Mantém só uma validação leve de formato,
-- consistente com pipeline_stages.status (migration 546).
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_status_check
  CHECK (status ~ '^[a-z0-9_]{1,40}$');
