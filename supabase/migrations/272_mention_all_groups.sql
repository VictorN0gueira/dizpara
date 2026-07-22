-- Migration 272: Flag "@all" (mencionar todos) para campanhas de grupo
--
-- Evolution API (Baileys) suporta mentionsEveryOne: boolean no payload de
-- /message/sendText e /message/sendMedia (confirmado no DTO Metadata,
-- classe base de SendTextDto e SendMediaDto) -- quando true, marca/notifica
-- todos os participantes do grupo, equivalente ao "@all" que o app oficial
-- do WhatsApp oferece no autocomplete de menção.
--
-- Flag de campanha (não por recipient): a mesma mensagem é enviada a todos
-- os grupos selecionados, então "marcar todos" é uma configuração única da
-- campanha, no mesmo padrão de media_url/media_type/scheduled_at. Só tem
-- efeito prático quando a campanha tem recipients recipient_type='wa_group'
-- (send-whatsapp ignora a flag no envio para lead).

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS mention_all_groups boolean NOT NULL DEFAULT false;
