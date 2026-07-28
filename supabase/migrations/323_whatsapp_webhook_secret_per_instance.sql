-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 7.3 da auditoria completa (2026-07-28): whatsapp-webhook validava um
-- ÚNICO segredo ESTÁTICO pra toda a plataforma (EVOLUTION_WEBHOOK_SECRET),
-- aceito via query string (a única forma possível — a Evolution API não
-- suporta headers customizados no webhook que ela mesma dispara). Qualquer
-- chamador que possuísse esse segredo conseguia forjar eventos atribuídos a
-- QUALQUER org, só sabendo (ou adivinhando) um instance_name — que não é
-- secreto, aparece na UI de Conexões.
--
-- Fix: um segredo ALEATÓRIO POR INSTÂNCIA, gerado no banco. O canal
-- (query string) continua sendo o único disponível — é uma limitação da
-- Evolution API, não algo que este projeto controla — mas agora cada
-- instância só aceita o SEU próprio segredo, então vazar/adivinhar o
-- instance_name de outra org não é mais suficiente pra forjar eventos nela.
-- ═══════════════════════════════════════════════════════════════════════════════

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS webhook_secret text;

UPDATE public.whatsapp_instances
SET webhook_secret = encode(gen_random_bytes(24), 'hex')
WHERE webhook_secret IS NULL;

ALTER TABLE public.whatsapp_instances
  ALTER COLUMN webhook_secret SET NOT NULL,
  ALTER COLUMN webhook_secret SET DEFAULT encode(gen_random_bytes(24), 'hex');

NOTIFY pgrst, 'reload schema';
