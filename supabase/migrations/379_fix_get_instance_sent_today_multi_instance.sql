-- ─────────────────────────────────────────────────────────────────────────────
-- 379: get_instance_sent_today enxerga campanhas multi-instância
--
-- PROBLEMA (Ultimate Code Review, achado 7.4 — ALTO):
--   get_instance_sent_today (migration 056) soma campaigns.sent_today
--   filtrando por campaigns.whatsapp_instance_id — a coluna LEGADA de
--   campanha single-instância, que fica NULL por design em campanhas
--   multi-instância (send-whatsapp:499 documenta isso).
--
--   send-whatsapp usa esta RPC pra somar quanto OUTRAS campanhas já enviaram
--   pelo mesmo chip hoje (p_exclude_campaign exclui só a campanha atual) e
--   comparar contra o teto diário de aquecimento. Duas campanhas
--   multi-instância compartilhando o mesmo chip nunca se enxergam uma na
--   outra por essa RPC — cada uma acha que está sozinha no chip e aplica o
--   teto individualmente, permitindo até 2x (ou Nx, para N campanhas
--   concorrentes) o volume diário pretendido no mesmo número. Exatamente o
--   cenário que essa checagem existe pra impedir.
--
--   Bug secundário: `id <> p_exclude_campaign` com p_exclude_campaign NULL
--   avalia pra NULL (não TRUE) em toda linha — se algum chamador passar NULL,
--   a função retorna 0 sempre, mascarando silenciosamente qualquer volume.
--
-- FIX: agrega por campaign_recipients.whatsapp_instance_id (populado pelo
--   assign_recipients_to_instances em modo multi, e também no modo legado)
--   em vez da coluna de campanha — mesmo padrão já usado e comprovado em
--   send-whatsapp/index.ts:1059-1071 pra contar "esta campanha, esta
--   instância, hoje". Generaliza pra todas as campanhas exceto a excluída, e
--   trata p_exclude_campaign NULL com IS NULL OR.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_instance_sent_today(
  p_instance_id      uuid,
  p_exclude_campaign uuid,
  p_today            date
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total int;
  v_midnight_utc timestamptz;
BEGIN
  -- p_today chega em BRT (UTC-3); meia-noite BRT = 03:00 UTC do mesmo dia
  -- (mesma conversão já usada em send-whatsapp/index.ts:1058).
  v_midnight_utc := (p_today::text || 'T03:00:00.000Z')::timestamptz;

  SELECT COUNT(*)
  INTO v_total
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE cr.whatsapp_instance_id = p_instance_id
    AND (p_exclude_campaign IS NULL OR cr.campaign_id <> p_exclude_campaign)
    AND cr.status IN ('enviado', 'abriu', 'clicou')
    AND cr.sent_at >= v_midnight_utc
    AND c.status IN ('enviando', 'pausada', 'concluida');

  RETURN COALESCE(v_total, 0);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_instance_sent_today(uuid, uuid, date) TO service_role;
