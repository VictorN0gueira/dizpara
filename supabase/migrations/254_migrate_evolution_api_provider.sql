-- Migration 254 — Migração de provedor da Evolution API (WhatsApp gateway)
--
-- O provedor da Evolution API mudou para um servidor novo, "do zero" (sem
-- as sessões/conexões WhatsApp que existiam no servidor antigo — não há
-- dados de sessão para migrar, confirmado com o operador).
--
-- whatsapp_instances.evolution_url é NOT NULL e é carimbado por
-- connect-whatsapp no momento em que a org conecta o WhatsApp, apontando
-- pro servidor que estava ativo naquele momento (ver 001_initial.sql:80).
-- Sem corrigir esse valor pra todas as linhas existentes:
--   - check-whatsapp-status, manage-whatsapp-instance e
--     validate-whatsapp-numbers passariam a rejeitar toda instância
--     existente com "Host não autorizado" (guarda de segurança que compara
--     o host salvo contra o host do EVOLUTION_API_URL atual).
--   - flow-processor, trigger-processor e admin-actions continuariam
--     silenciosamente batendo no servidor antigo (morto).
--
-- Como o servidor novo não tem nenhuma sessão dessas instâncias, o status
-- salvo também é resetado pra refletir a realidade — sem isso o painel
-- mostraria "conectado" pra conexões que na verdade não existem mais.

update public.whatsapp_instances
set evolution_url = 'https://api-evolution-api.d1bqam.easypanel.host',
    evolution_key = '',
    status = 'disconnected',
    qr_code = null,
    connected_at = null;
