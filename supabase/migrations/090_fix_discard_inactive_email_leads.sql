-- Migration 090: Corrige discard_inactive_email_leads para filtrar apenas campanhas de prospecção
--
-- A migration 089 não filtrava por campaign_type, o que faria leads de campanhas
-- de marketing/broadcast serem descartados por "inatividade de e-mail" — incorreto,
-- pois esses leads não são prospects e o link de descadastro nunca foi exibido para eles.
--
-- Regra ajustada: apenas campanhas com campaign_type = 'prospecting' contam para
-- o gatilho de descarte, alinhado à mesma lógica do WhatsApp e dos ícones do Kanban.

CREATE OR REPLACE FUNCTION public.discard_inactive_email_leads()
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
    SELECT DISTINCT
      l.id,
      l.org_id,
      l.name,
      l.status,
      l.tags,
      l.notes,
      MAX(cr.sent_at) AS last_sent_at
    FROM leads l
    JOIN campaign_recipients cr ON cr.lead_id = l.id
    JOIN campaigns c            ON c.id = cr.campaign_id
    WHERE
      l.status = 'em_contato'
      -- Apenas campanhas de prospecção (não marketing/broadcast)
      AND c.channel = 'email'
      AND c.campaign_type = 'prospecting'
      -- Campanha enviada há mais de 21 dias
      AND cr.sent_at < NOW() - INTERVAL '21 days'
      -- Lead nunca abriu nenhum e-mail de prospecção (todos ainda em 'enviado')
      AND NOT EXISTS (
        SELECT 1
        FROM campaign_recipients cr2
        JOIN campaigns c2 ON c2.id = cr2.campaign_id
        WHERE cr2.lead_id = l.id
          AND c2.channel = 'email'
          AND c2.campaign_type = 'prospecting'
          AND cr2.status IN ('abriu', 'clicou')
      )
      -- Não tem engajamento ativo pelo WhatsApp (para não descartar lead que está
      -- em negociação pelo outro canal)
      AND NOT EXISTS (
        SELECT 1
        FROM campaign_recipients cr3
        JOIN campaigns c3 ON c3.id = cr3.campaign_id
        WHERE cr3.lead_id = l.id
          AND c3.channel = 'whatsapp'
          AND cr3.sent_at > NOW() - INTERVAL '21 days'
      )
    GROUP BY l.id, l.org_id, l.name, l.status, l.tags, l.notes
    -- Limite de segurança por execução — evita lock contention em orgs grandes
    LIMIT 500
  LOOP
    v_note := '📭 Descartado automaticamente por inatividade de e-mail em ' ||
      TO_CHAR(NOW() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || 'h (Brasília).' ||
      E'\n\nNenhum e-mail de prospecção foi aberto nos últimos 21 dias.';

    v_notes := TRIM(COALESCE(v_lead.notes, ''));
    IF v_notes <> '' THEN
      v_notes := v_notes || E'\n' || v_note;
    ELSE
      v_notes := v_note;
    END IF;

    -- Adiciona tag sem duplicar
    v_tags := COALESCE(v_lead.tags, ARRAY[]::TEXT[]);
    IF NOT ('sem-engajamento-email' = ANY(v_tags)) THEN
      v_tags := v_tags || ARRAY['sem-engajamento-email'];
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
        v_lead.name || ' descartado por inatividade de e-mail',
        'Nenhum e-mail de prospecção foi aberto em 21 dias. Lead movido automaticamente para Descartado.',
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

-- Permissões: apenas service_role pode chamar diretamente
REVOKE ALL ON FUNCTION public.discard_inactive_email_leads() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.discard_inactive_email_leads() TO service_role;
