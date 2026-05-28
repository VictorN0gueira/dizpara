-- Migration 096: Descarte automático de leads inativos via WhatsApp
--
-- Regra: lead em 'em_contato' que recebeu mensagem outbound pelo WhatsApp
-- há mais de 7 dias sem nenhuma resposta (mensagem inbound) desde então
-- → movido para 'descartado' com tag 'sem-resposta-whatsapp'.
--
-- Proteção cruzada: leads com abertura de e-mail recente (últimos 7 dias) NÃO
-- são descartados — podem estar engajados pelo canal de e-mail.

CREATE OR REPLACE FUNCTION public.discard_inactive_whatsapp_leads()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count  INTEGER := 0;
  v_lead   RECORD;
  v_note   TEXT;
  v_tags   TEXT[];
  v_notes  TEXT;
BEGIN
  FOR v_lead IN
    SELECT
      l.id,
      l.org_id,
      l.name,
      l.status,
      l.tags,
      l.notes,
      MAX(wm_out.sent_at) AS last_outbound_at
    FROM leads l
    JOIN whatsapp_messages wm_out
      ON wm_out.lead_id  = l.id
     AND wm_out.direction = 'outbound'
    WHERE
      l.status = 'em_contato'
      -- Última mensagem outbound enviada há mais de 7 dias
      AND wm_out.sent_at < NOW() - INTERVAL '7 days'
      -- Nenhuma resposta (inbound) do lead nos últimos 7 dias
      AND NOT EXISTS (
        SELECT 1
        FROM whatsapp_messages wm_in
        WHERE wm_in.lead_id   = l.id
          AND wm_in.direction = 'inbound'
          AND wm_in.sent_at   > NOW() - INTERVAL '7 days'
      )
      -- Proteção cruzada: não descarta se houve abertura de e-mail recente
      AND NOT EXISTS (
        SELECT 1
        FROM campaign_recipients cr
        JOIN campaigns c ON c.id = cr.campaign_id
        WHERE cr.lead_id = l.id
          AND c.channel  = 'email'
          AND cr.status  IN ('abriu', 'clicou')
          AND cr.sent_at > NOW() - INTERVAL '7 days'
      )
    GROUP BY l.id, l.org_id, l.name, l.status, l.tags, l.notes
    HAVING MAX(wm_out.sent_at) < NOW() - INTERVAL '7 days'
    -- Limite de segurança por execução
    LIMIT 500
  LOOP
    v_note := '📵 Descartado automaticamente por inatividade no WhatsApp em ' ||
      TO_CHAR(NOW() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || 'h (Brasília).' ||
      E'\n\nNenhuma resposta recebida nos últimos 7 dias após contato pelo WhatsApp.';

    v_notes := TRIM(COALESCE(v_lead.notes, ''));
    IF v_notes <> '' THEN
      v_notes := v_notes || E'\n' || v_note;
    ELSE
      v_notes := v_note;
    END IF;

    -- Adiciona tag sem duplicar
    v_tags := COALESCE(v_lead.tags, ARRAY[]::TEXT[]);
    IF NOT ('sem-resposta-whatsapp' = ANY(v_tags)) THEN
      v_tags := v_tags || ARRAY['sem-resposta-whatsapp'];
    END IF;

    UPDATE leads
      SET status = 'descartado',
          tags   = v_tags,
          notes  = v_notes
    WHERE id     = v_lead.id
      AND org_id = v_lead.org_id
      AND status = 'em_contato'; -- condição atômica — previne race condition

    IF FOUND THEN
      INSERT INTO notifications (org_id, title, body, type, link)
      VALUES (
        v_lead.org_id,
        v_lead.name || ' descartado por inatividade no WhatsApp',
        'Nenhuma resposta em 7 dias após contato pelo WhatsApp. Lead movido automaticamente para Descartado.',
        'info',
        '/pipeline'
      );
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'discarded', v_count,
    'ran_at',    NOW()
  );
END;
$$;

-- Apenas service_role pode chamar diretamente
REVOKE ALL ON FUNCTION public.discard_inactive_whatsapp_leads() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.discard_inactive_whatsapp_leads() TO service_role;

-- ── pg_cron: diariamente às 07:30 UTC (04:30 BRT) ─────────────────────────
-- Roda 30 min depois do cron de e-mail (07:00 UTC) para evitar concorrência
-- no mesmo segundo em orgs com muitos leads.
DO $$
BEGIN
  PERFORM cron.unschedule('dizpara-discard-inactive-whatsapp');
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

SELECT cron.schedule(
  'dizpara-discard-inactive-whatsapp',
  '30 7 * * *',
  $$ SELECT public.discard_inactive_whatsapp_leads(); $$
);
