-- Migration 011: Variantes de mensagem A/B/C para campanhas WhatsApp
-- Aplicar manualmente no Supabase Dashboard → SQL Editor

-- Array de variantes de corpo da mensagem (JSONB) ex: [{"body":"..."},{"body":"..."}]
-- Quando null, usa body_text padrão. Quando preenchido, sorteia uma variante por destinatário.
alter table public.campaigns
  add column if not exists body_variants jsonb default null;
