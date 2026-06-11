-- Migration 174: adiciona campaigns à publicação supabase_realtime
-- Necessário para que o Analytics Dashboard receba atualizações em tempo real
-- quando campanhas são criadas, enviadas ou concluídas.

ALTER TABLE public.campaigns REPLICA IDENTITY FULL;
ALTER PUBLICATION supabase_realtime ADD TABLE public.campaigns;
