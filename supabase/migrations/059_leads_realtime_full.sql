-- Migration 059: Habilita REPLICA IDENTITY FULL na tabela leads
-- Necessário para que eventos Realtime de UPDATE incluam o registro ANTIGO completo
-- Sem isso, payload.old contém apenas a PK, impossibilitando saber qual coluna
-- o lead saiu — automações que movem leads não invalidam a coluna de origem

ALTER TABLE public.leads REPLICA IDENTITY FULL;
