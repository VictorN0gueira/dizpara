-- Ultimate Code Review — Fase 4.6 (MÉDIO): anonymize_inactive_leads().
--
-- Achado original tinha duas partes:
--
--   1. "status != 'qualificado' exclui todo lead com status NULL (nunca
--      anonimizado)" — verificado direto em produção: `leads.status` é
--      NOT NULL (default 'novo') e существe zero linha com status NULL hoje
--      (`information_schema.columns` + `count(*) WHERE status IS NULL = 0`).
--      Estruturalmente impossível pelo schema atual — nada a corrigir aqui,
--      documentado como achado que não se confirmou (regra de ouro: nenhum
--      achado é corrigido sem evidência, incluindo achados que a evidência
--      derruba).
--
--   2. "LIMIT 500 diário nunca zera backlog" — ao contrário de
--      cleanup_old_data (Fase 4.3), esta função NÃO marca nada como
--      "concluído prematuramente": cada lead não processado hoje continua
--      elegível amanhã (`lgpd_erased_at IS NULL`), então o mecanismo já é
--      autocorretivo — um backlog grande esvazia em N dias, nunca fica
--      permanentemente preso. Backlog elegível hoje em produção: 0 leads.
--      Ainda assim, sobe o teto de 500 → 2000/dia (mesma ordem de grandeza
--      do LIMIT já usado em cleanup_old_data pra tabelas maiores) como
--      margem de segurança contra o crescimento da base — RPC de lead único
--      é barata, sem custo real em processar mais por execução.

CREATE OR REPLACE FUNCTION public.anonymize_inactive_leads()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cutoff      timestamptz := NOW() - INTERVAL '12 months';
  v_lead        RECORD;
  v_result      jsonb;
  v_anonymized  integer := 0;
  v_skipped     integer := 0;
BEGIN
  FOR v_lead IN
    SELECT l.id, l.org_id
    FROM public.leads l
    WHERE l.lgpd_erased_at IS NULL
      AND l.status != 'qualificado'
      AND l.created_at < v_cutoff
      AND NOT EXISTS (
        SELECT 1 FROM public.campaign_recipients cr
        WHERE cr.lead_id = l.id
          AND (
            cr.sent_at >= v_cutoff
            OR cr.replied_at >= v_cutoff
            OR cr.status IN ('pendente', 'processando')
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.whatsapp_messages wm
        WHERE wm.lead_id = l.id AND wm.sent_at >= v_cutoff
      )
    LIMIT 2000
  LOOP
    v_result := public.erase_lead_data(v_lead.id, v_lead.org_id);
    IF (v_result->>'ok')::boolean THEN
      v_anonymized := v_anonymized + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'anonymized', v_anonymized,
    'skipped',    v_skipped,
    'cutoff',     v_cutoff,
    'ran_at',     NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.anonymize_inactive_leads() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.anonymize_inactive_leads() TO service_role;
