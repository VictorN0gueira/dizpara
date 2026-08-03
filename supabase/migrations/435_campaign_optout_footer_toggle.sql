-- Toggle por campanha pra controlar se o rodapé de aviso de opt-out
-- ("Para não receber mais mensagens, responda PARAR.") é anexado às
-- mensagens enviadas. Pedido pelo usuário (2026-08-03) após ver o
-- rodapé numa conversa real e querer o mesmo padrão de configuração
-- das outras "Configurações anti-ban" (send_speed/daily_limit/etc).
--
-- IMPORTANTE: este toggle controla SÓ o envio do aviso. O bloqueio
-- automático que ocorre quando um lead responde "PARAR"/"SAIR"/"STOP"
-- (regex OPT_OUT em whatsapp-webhook/index.ts, seta
-- leads.unsubscribed_whatsapp=true) continua incondicional, ligado ou
-- não — é exigência legal (LGPD Art. 18 §2, direito de oposição) que
-- não deveria depender de configuração de anti-ban. Decisão deliberada
-- pra não abrir risco jurídico à plataforma.
--
-- DEFAULT true: toda campanha (nova ou já existente) mantém o
-- comportamento atual (aviso enviado) a menos que o usuário desligue
-- conscientemente — mesmo padrão de segurança-por-padrão de
-- daily_limit/random_interval.
ALTER TABLE public.campaigns
  ADD COLUMN send_optout_footer boolean NOT NULL DEFAULT true;
