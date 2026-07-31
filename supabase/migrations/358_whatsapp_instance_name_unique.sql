-- Ultimate Code Review — Fase 2.2 (CRÍTICO): sequestro de sessão WhatsApp
-- entre organizações.
--
-- `instance_name` é texto livre digitado pelo usuário (validado só no
-- cliente, Connections.tsx) e nunca teve UNIQUE. connect-whatsapp/index.ts
-- insere a linha nova sem checar se o nome já pertence a OUTRA org
-- (:135-145) e, ao conectar, se a Evolution já tiver uma instância com esse
-- nome (:187-197), o fluxo pula a criação e reconecta na instância
-- EXISTENTE — que é a sessão real de outra org. Org B, só sabendo/adivinhando
-- o nome da instância de Org A, passa a receber os webhooks e conseguir
-- enviar mensagens pelo número da vítima.
--
-- Confirmado sem duplicatas em produção antes de aplicar (0 rows na query
-- de verificação) — UNIQUE pode ser criado sem quebrar dado existente.
-- Verificado 3 instâncias totais, 0 duplicadas por nome.

ALTER TABLE public.whatsapp_instances
  ADD CONSTRAINT whatsapp_instances_instance_name_key UNIQUE (instance_name);
