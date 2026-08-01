-- Achados 27.4 e 27.5 (Ultimate Code Review, ALTO): as duas rotinas de
-- descarte automático por inatividade tinham bugs opostos que mandavam
-- exatamente os leads MAIS ativos pro descarte.
--
-- 27.4 — discard_inactive_email_leads (migration 089): o WHERE filtrava
-- cr.sent_at < NOW()-21d NA LINHA, não no lead — bastava UM
-- campaign_recipients antigo existir (mesmo com outro mais recente) pra o
-- lead entrar no resultado. Lead que recebeu e-mail há 40 dias E ontem
-- (sequência ativa) ia pra 'descartado' com a nota "Nenhum e-mail foi
-- aberto nos últimos 21 dias" — falso, ele está em sequência corrente. A
-- irmã 096 já usa o padrão certo (HAVING MAX(...) < NOW()-N dias); 089
-- nunca teve.
--
-- 27.5 — discard_inactive_whatsapp_leads (migration 096): a guarda de
-- resposta é NOT EXISTS (inbound NOS ÚLTIMOS 7 DIAS) em vez de NOT EXISTS
-- (inbound DEPOIS DO ÚLTIMO OUTBOUND). Lead que respondeu há 20 dias (mas
-- não recebeu nova mensagem nossa desde então) tem outbound antigo E
-- resposta antiga — a resposta existe, só não está na janela fixa de 7
-- dias — e vai pro descarte com a nota "Nenhuma resposta recebida",
-- afirmação falsa: é exatamente o lead mais quente da base (respondeu e
-- está esperando retorno).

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
    SELECT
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
      -- Só campanhas de e-mail
      AND c.channel = 'email'
      -- Lead nunca abriu nenhum e-mail (todos ainda em 'enviado')
      AND NOT EXISTS (
        SELECT 1
        FROM campaign_recipients cr2
        JOIN campaigns c2 ON c2.id = cr2.campaign_id
        WHERE cr2.lead_id = l.id
          AND c2.channel = 'email'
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
    -- Fix 27.4: a data-limite avalia o ÚLTIMO envio (agregado), não uma
    -- linha qualquer — lead com envio recente na mesma sequência não entra
    -- aqui mesmo tendo envios antigos.
    HAVING MAX(cr.sent_at) < NOW() - INTERVAL '21 days'
    -- Limite de segurança por execução — evita lock contention em orgs grandes
    LIMIT 500
  LOOP
    v_note := '📭 Descartado automaticamente por inatividade de e-mail em ' ||
      TO_CHAR(NOW() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || 'h (Brasília).' ||
      E'\n\nNenhum e-mail foi aberto nos últimos 21 dias.';

    v_notes := TRIM(COALESCE(v_lead.notes, ''));
    IF v_notes <> '' THEN
      v_notes := v_notes || E'\n' || v_note;
    ELSE
      v_notes := v_note;
    END IF;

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
      AND status = 'em_contato';

    IF FOUND THEN
      INSERT INTO notifications (org_id, title, body, type, link)
      VALUES (
        v_lead.org_id,
        v_lead.name || ' descartado por inatividade de e-mail',
        'Nenhum e-mail foi aberto em 21 dias. Lead movido automaticamente para Descartado.',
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
      -- Fix 27.5: nenhuma resposta (inbound) DEPOIS do último outbound —
      -- não "nenhuma resposta nos últimos 7 dias". Lead que respondeu há
      -- 20 dias e não recebeu nova mensagem nossa desde então continua
      -- "respondido", não "sem resposta".
      AND NOT EXISTS (
        SELECT 1
        FROM whatsapp_messages wm_in
        WHERE wm_in.lead_id   = l.id
          AND wm_in.direction = 'inbound'
          AND wm_in.sent_at   > (
            SELECT MAX(wm_out2.sent_at)
            FROM whatsapp_messages wm_out2
            WHERE wm_out2.lead_id = l.id
              AND wm_out2.direction = 'outbound'
          )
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
      AND status = 'em_contato';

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
