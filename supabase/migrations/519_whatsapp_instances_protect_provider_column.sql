-- Defesa em profundidade: mesma logica ja aplicada a meta_token_vault_id na
-- migration 515 -- um admin/owner da propria org nao deve conseguir setar
-- provider='meta_official' via UPDATE direto (PATCH no PostgREST) numa
-- instancia que nunca passou pelo handshake OAuth real do Embedded Signup.
-- Achado na revisao de seguranca da Task 6 (Fase 2, camada de provedor e
-- envio da API oficial do WhatsApp) -- impacto pratico analisado como baixo
-- (a instancia ficaria sem token real, so quebraria o proprio envio), mas
-- reforcado por consistencia com a mesma migration que ja protege a coluna
-- meta_token_vault_id.
REVOKE UPDATE (provider) ON public.whatsapp_instances FROM authenticated;
