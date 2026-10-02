-- 559_instance_sent_today_sees_transactional_sends.sql
--
-- Achado CRITICAL da auditoria 2026-10-02 (agente de concorrência
-- cross-cutting): get_instance_sent_today -- o teto diário real que
-- checkWhatsAppSendGuard usa pra BLOQUEAR envio (_shared/whatsapp-send-guard.ts,
-- code 'warmup_daily_cap') -- só contava public.campaign_recipients. Qualquer
-- envio de automação clássica (trigger-processor, action send_whatsapp) ou do
-- follow-up por estágio (mesmo motor, via sendPipelineFollowupMessage) nunca
-- entrava nessa contagem -- o pacing diário de aquecimento/saúde simplesmente
-- não existia pra esses 2 canais, deixando o teto MENSAL do follow-up
-- (migration 558) como único freio real contra uma rajada (bulk-move de
-- leads + regra immediate = centenas de mensagens em segundos, sem nenhum
-- pacing, risco real de banimento do número pela Meta/WhatsApp).
--
-- Por que não usar public.whatsapp_messages como fonte adicional (abordagem
-- óbvia, mas DESCARTADA depois de rastrear os 2 call sites de escrita):
-- campanhas TAMBÉM gravam em whatsapp_messages -- o eco da Evolution
-- (whatsapp-webhook/index.ts, fromMe:true) grava QUALQUER outbound
-- indiscriminadamente, e recordOutbound (Meta oficial) é chamado tanto por
-- send-whatsapp/index.ts (campanha) quanto por trigger-processor. Somar
-- whatsapp_messages por cima de campaign_recipients contaria campanha 2x,
-- fazendo o teto diário disparar cedo demais e travar campanhas legítimas de
-- QUALQUER cliente -- regressão pior que o gap original.
--
-- Fix real: public.transactional_send_log (migration 506) é escrito
-- SOMENTE por trigger-processor/flow-processor/invite-member/
-- send-transactional-email -- NUNCA por send-whatsapp (confirmado por
-- grep) -- fonte limpa, sem sobreposição com campanha. trigger-processor
-- (index.ts, actionSendWhatsApp) foi atualizado nesta mesma rodada pra
-- gravar `instance_id` dentro de `metadata` em todos os 7 call sites de
-- logTransactionalSend (antes ausente) -- sem isso não dava pra escopar
-- por instância aqui.
CREATE OR REPLACE FUNCTION public.get_instance_sent_today(p_instance_id uuid, p_exclude_campaign uuid, p_today date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_campaign_total int;
  v_transactional_total int;
  v_midnight_utc timestamptz;
BEGIN
  v_midnight_utc := (p_today::text || 'T03:00:00.000Z')::timestamptz;

  SELECT COUNT(*)
  INTO v_campaign_total
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND (p_exclude_campaign IS NULL OR cr.campaign_id <> p_exclude_campaign)
    AND cr.status IN ('enviado', 'abriu', 'clicou')
    AND cr.sent_at >= v_midnight_utc
    AND c.status IN ('enviando', 'pausada', 'concluida');

  SELECT COUNT(*)
  INTO v_transactional_total
  FROM public.transactional_send_log tsl
  WHERE tsl.channel = 'whatsapp'
    AND tsl.status = 'sent'
    AND (tsl.metadata->>'instance_id') = p_instance_id::text
    AND tsl.created_at >= v_midnight_utc;

  RETURN COALESCE(v_campaign_total, 0) + COALESCE(v_transactional_total, 0);
END;
$function$;

COMMENT ON FUNCTION public.get_instance_sent_today(uuid, uuid, date) IS
  'Teto diário real (usado por checkWhatsAppSendGuard pra bloquear envio,
  code warmup_daily_cap) -- soma campaign_recipients (campanhas) +
  transactional_send_log filtrado por metadata->>instance_id (automações
  clássicas E follow-up por estágio, migration 559). NUNCA somar
  whatsapp_messages aqui -- campanha também escreve lá (eco Evolution +
  recordOutbound Meta), geraria dupla contagem.';
