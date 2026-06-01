-- Anti-ban: circuit-breaker de saúde do número WhatsApp.
-- Conta falhas REAIS de envio consecutivas por campanha (resetadas a cada envio OK).
-- Quando atinge o limite (5), o send-whatsapp pausa a campanha (pause_reason='error')
-- e notifica — sinal de chip com restrição/throttling do WhatsApp. Como batchSize=1
-- (1 envio por invocação), o contador precisa ser persistido entre invocações.

alter table public.campaigns
  add column if not exists consecutive_failures integer not null default 0;
