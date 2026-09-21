-- Migration 521 — Bloco C (Templates + janela de 24h) da integração com a
-- API oficial do WhatsApp (Meta Cloud API).
--
-- 1) parameter_format em whatsapp_templates: a Meta permite templates com
--    parâmetros NOMEADOS ({{nome}}) ou POSICIONAIS ({{1}}) -- a distinção
--    vem do template em si (templates criados pelo cliente direto no
--    painel da Meta podem vir POSITIONAL), não é uma escolha nossa no
--    momento do envio. Default POSITIONAL: é o caso mais conservador pra
--    um template recém-criado localmente (draft) que ainda não foi
--    sincronizado com um valor confirmado.
--
-- 2) Índice parcial pra achar rápido a última mensagem inbound de um
--    instance_id+phone -- é a fonte da checagem de janela de 24h (C.3),
--    que roda no momento do envio (síncrono, bloqueia o disparo até
--    responder) e por isso não pode ser lenta. Nenhum índice existente
--    cobre isso -- todos são chaveados por org_id ou lead_id, nunca
--    instance_id+phone+direction juntos (confirmado por grep em todas as
--    migrations existentes).

ALTER TABLE public.whatsapp_templates
  ADD COLUMN parameter_format text NOT NULL DEFAULT 'POSITIONAL'
    CHECK (parameter_format IN ('POSITIONAL', 'NAMED'));

CREATE INDEX idx_whatsapp_messages_instance_phone_inbound
  ON public.whatsapp_messages (instance_id, phone, sent_at DESC)
  WHERE direction = 'inbound';
