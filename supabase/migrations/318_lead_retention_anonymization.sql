-- Fase 3.6 da auditoria completa (2026-07-28): leads NUNCA eram deletados
-- nem anonimizados por nenhum job automático — 077_data_retention.sql só
-- cobre logs/mensagens/recipients, e o próprio aviso ao usuário diz
-- explicitamente "seus leads não são afetados". Dado pessoal de quem nunca
-- deu consentimento (leads capturados via Google Maps, base legal
-- legítimo interesse) sem prazo de retenção contraria LGPD Art. 15/16.
--
-- Decisão do usuário (2026-07-28): anonimizar leads sem NENHUMA interação
-- (envio, resposta, abertura/clique via status, mensagem WhatsApp) há mais
-- de 12 meses. Reaproveita erase_lead_data() (Fase 3.3) como único
-- mecanismo de anonimização — mesmo caminho usado por solicitações LGPD
-- manuais, nunca duplicado.
--
-- Escopo deliberadamente conservador:
--   • Exclui leads com status='qualificado' — relação comercial em
--     andamento pode ter base legal distinta de legítimo interesse
--     (execução de contrato, Art. 7º V), fora do escopo desta correção.
--   • Exclui leads com recipient 'pendente'/'processando' — pode estar na
--     fila de uma campanha nova que ainda não gerou sent_at.
--   • Já anonimizados (lgpd_erased_at IS NOT NULL) nunca reprocessados —
--     erase_lead_data() já garante isso, mas filtra aqui também pra não
--     gastar a chamada de RPC em vão.
--   • Lote de 500 por execução — mesmo padrão de LIMIT do cleanup_old_data
--     (077), evita transação longa em bases grandes.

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
    LIMIT 500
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

-- Diário às 04:00 BRT (07:00 UTC) — fora do horário comercial, depois do
-- cleanup_old_data (03:30 BRT) pra não competir por I/O na mesma janela.
DO $$
BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-anonymize-inactive-leads'); EXCEPTION WHEN OTHERS THEN NULL; END;
END;
$$;

SELECT cron.schedule('dizpara-anonymize-inactive-leads', '0 7 * * *',
  $$ SELECT public.anonymize_inactive_leads(); $$);
