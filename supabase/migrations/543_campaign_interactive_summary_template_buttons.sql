-- Migration 543 — corrige campaign_interactive_summary pra contar também
-- botões de TEMPLATE oficial da Meta (Fase 3), não só a feature antiga de
-- "mensagens interativas" (Fase 7).
--
-- Achado real (levantamento de prontidão, 2026-09-30): o KPI "Cliques em
-- botão %" em CampaignDetail.tsx fica permanentemente ausente pra QUALQUER
-- campanha 100% WhatsApp oficial (meta_official) que usa template com botão
-- (QUICK_REPLY/URL/PHONE_NUMBER) — não por falta de dado, o clique É
-- rastreado corretamente (meta-whatsapp-webhook/extract-meta.ts:166-183
-- trata msg.type==='button', o evento exato que a Meta dispara pra clique em
-- botão de TEMPLATE, com parseDizparaPayload decodificando o payload
-- sintético `dzp1.<indice>.<intent>` gerado em
-- _shared/whatsapp/template-send.ts:paramFromButton; e
-- meta-whatsapp-webhook/index.ts:525-532 grava em campaign_button_events
-- normalmente). O bug está no DENOMINADOR: `sent_count`, definido na
-- migration 308, só contava `cr.interactive_kind IS NOT NULL` — coluna
-- populada em send-whatsapp/index.ts SOMENTE pelo caminho `campaignInteractive`
-- (a feature de mensagens interativas livres, Fase 7), nunca pelo caminho
-- `dispatchMetaMessage`/template (Fase 3). E a feature de mensagens
-- interativas livres está bloqueada na origem pro chip Meta desde a
-- migration 529 (ver CLAUDE.md/memória — Modo Livre com interativa não
-- existe mais pra meta_official) — ou seja, `interactive_kind` é SEMPRE
-- NULL em toda campanha 100% Meta, e `hasInteractiveData` (CampaignDetail.tsx)
-- é sempre falso, escondendo o card mesmo com cliques reais já gravados em
-- campaign_button_events.
--
-- Fix: soma ao sent_count os destinatários com message_variant='template'
-- (Fase 3, migration 531 — só é setado no momento do envio bem-sucedido,
-- mesmo padrão de interactive_kind) cujo template vinculado (via
-- campaign_steps.whatsapp_template_id pra sequência, senão
-- campaigns.whatsapp_template_id — mesma resolução de officialTemplate em
-- send-whatsapp/index.ts) tem componente BUTTONS. degraded_count e
-- clicked_count ficam exatamente como estavam (clicked_count já é agnóstico
-- de origem — conta campaign_button_events direto).
--
-- COALESCE(wt.components, '[]'::jsonb) evita depender de semântica de STRICT
-- de jsonb_array_elements(NULL) — explícito é melhor que supor.

CREATE OR REPLACE FUNCTION public.campaign_interactive_summary(p_campaign_id uuid)
RETURNS TABLE(sent_count bigint, degraded_count bigint, clicked_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COUNT(*) FILTER (
      WHERE cr.interactive_kind IS NOT NULL
         OR (
           cr.message_variant = 'template'
           AND EXISTS (
             SELECT 1
             FROM jsonb_array_elements(COALESCE(wt.components, '[]'::jsonb)) AS comp
             WHERE comp->>'type' = 'BUTTONS'
           )
         )
    ) AS sent_count,
    COUNT(*) FILTER (WHERE cr.interactive_degraded) AS degraded_count,
    (
      SELECT COUNT(DISTINCT cbe.recipient_id)
      FROM public.campaign_button_events cbe
      WHERE cbe.campaign_id = p_campaign_id
    ) AS clicked_count
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  LEFT JOIN public.campaign_steps cs ON cs.id = cr.step_id
  LEFT JOIN public.whatsapp_templates wt ON wt.id = COALESCE(cs.whatsapp_template_id, c.whatsapp_template_id)
  WHERE cr.campaign_id = p_campaign_id
    AND c.org_id = public.my_org_id();
$$;

-- CREATE OR REPLACE preserva o OID da função (grants não se perdem), mas
-- restatar explicitamente nomeando as 3 roles (PUBLIC, anon, authenticated)
-- segue o padrão exigido pelo CLAUDE.md pra qualquer função sensível, em vez
-- de confiar que o estado herdado das migrations 308/485 continua correto.
REVOKE ALL ON FUNCTION public.campaign_interactive_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campaign_interactive_summary(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
