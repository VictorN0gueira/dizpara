-- Migration 549: Teto universal de estágios de pipeline por organização
--
-- Protege a UI do Kanban (não faz sentido ter dezenas de colunas visíveis),
-- não é um limite de plano -- por isso não mexe em plan_resource_limit()
-- (CASE gigante com histórico de perder lógica de outros planos ao ser
-- reescrito, ver CLAUDE.md). Teto único pra todas as orgs, independente do
-- plano: 15 estágios ATIVOS (contando os 4-5 de sistema).

CREATE OR REPLACE FUNCTION public.enforce_pipeline_stage_count_cap()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_count INT;
  v_cap CONSTANT INT := 15;
BEGIN
  -- Inserts de estágio de sistema (seed de org nova, "Ativar coluna Vendido")
  -- nunca são bloqueados pelo teto -- só estágios customizados consomem a
  -- vaga de forma restringível.
  IF NEW.is_system THEN
    RETURN NEW;
  END IF;

  -- Serializa INSERTs concorrentes da MESMA org -- sem isso, 2 cliques
  -- rápidos em "+ Adicionar estágio" (2 abas, requisição retentada) podem
  -- ambos contar o mesmo total e passar do teto juntos (mesma classe de bug
  -- documentada no CLAUDE.md para contagem de recursos sem lock adequado).
  -- Advisory lock em vez de FOR UPDATE porque pode não haver nenhuma linha
  -- existente da org pra travar.
  --
  -- Achado MEDIUM de revisão (2026-10-01, antes de qualquer deploy): seed=0
  -- colide de verdade com o lock de claim_refund_slot() (migrations
  -- 280/372: hashtextextended(coalesce(p_card_fingerprint, p_org_id::text), 0))
  -- pra orgs sem card_fingerprint salvo -- mesma função, mesmo seed, mesma
  -- entrada. Seed=1 desambigua os dois namespaces completamente.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.org_id::text, 1));

  SELECT count(*) INTO v_count FROM public.pipeline_stages
    WHERE org_id = NEW.org_id AND deleted_at IS NULL;

  IF v_count >= v_cap THEN
    RAISE EXCEPTION 'limite de % estágios de pipeline por organização atingido', v_cap
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_pipeline_stage_count_cap_trigger ON public.pipeline_stages;
CREATE TRIGGER enforce_pipeline_stage_count_cap_trigger
  BEFORE INSERT ON public.pipeline_stages
  FOR EACH ROW EXECUTE FUNCTION public.enforce_pipeline_stage_count_cap();
