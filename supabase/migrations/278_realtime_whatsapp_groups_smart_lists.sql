-- Habilita Supabase Realtime (postgres_changes) nas tabelas whatsapp_groups
-- e smart_lists — sem isso, as subscrições adicionadas no frontend
-- (WhatsAppGroups.tsx, WhatsAppGroupDetail.tsx, SmartLists.tsx) ficam
-- silenciosamente sem receber nenhum evento, mesmo com o código correto.
--
-- campaigns/campaign_recipients/leads já estavam na publication (usados por
-- Campaigns.tsx/CampaignDetail.tsx/Leads.tsx); whatsapp_groups e smart_lists
-- são as duas tabelas novas que passam a emitir eventos de tempo real.

ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_groups;
ALTER PUBLICATION supabase_realtime ADD TABLE public.smart_lists;
