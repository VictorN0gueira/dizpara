-- Habilita Supabase Realtime (postgres_changes) nas tabelas whatsapp_groups
-- e smart_lists — sem isso, as subscrições adicionadas no frontend
-- (WhatsAppGroups.tsx, WhatsAppGroupDetail.tsx, SmartLists.tsx) ficam
-- silenciosamente sem receber nenhum evento, mesmo com o código correto.
--
-- campaigns/campaign_recipients/leads já estavam na publication (usados por
-- Campaigns.tsx/CampaignDetail.tsx/Leads.tsx); whatsapp_groups e smart_lists
-- são as duas tabelas novas que passam a emitir eventos de tempo real.

-- Ultimate Code Review Fase 0.4: guarda de idempotência (ver 174).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'whatsapp_groups'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_groups;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'smart_lists'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.smart_lists;
  END IF;
END $$;
