-- Migration 479 — Fase 4a da mega-auditoria "de cabo a rabo" (2026-09-04):
-- fecha o achado mais grave do dia inteiro — 6 RPCs que descriptografam
-- segredo do Vault (chaves de IA, tokens MCP, credenciais HTTP) ou vazam
-- conteúdo de RAG, todas abertas pra anon E authenticated via PostgREST.
--
-- Mesma causa raiz de sempre, documentada no CLAUDE.md: "REVOKE ALL ...
-- FROM PUBLIC" sem nomear anon/authenticated é um no-op neste projeto —
-- ALTER DEFAULT PRIVILEGES já concedeu EXECUTE direto pras roles. O texto
-- das migrations originais (233, 234, 257, 258, 415) já dizia claramente
-- "só service_role deveria executar" — só o REVOKE nunca fechou de fato.
--
-- ── Cenário de exploração confirmado (o pior já achado nesta mega-auditoria) ──
-- get_ai_vault_secret(uuid) não tem NENHUM filtro de org/dono — é
-- `SELECT decrypted_secret FROM vault.decrypted_secrets WHERE id = p_secret_id`.
-- Qualquer `anon` sem login que descubra (ou adivinhe) um UUID de secret do
-- Vault decodifica o segredo. As outras 3 (get_ai_agent_key, get_mcp_server_key,
-- get_http_tool_credential_secret) filtram por (id, org_id), mas p_org_id é
-- cru — qualquer usuário autenticado da PRÓPRIA org já extrai a chave paga de
-- IA/MCP/HTTP sem nunca ter tido permissão de "salvar credencial" (o gate de
-- owner/admin só existe nas Edge Functions save-*-credential, nunca nestas
-- RPCs). Um `credential_id`+`org_id` de OUTRA org (visível via qualquer
-- vazamento incidental — log, print, backup) descriptografa o segredo dela
-- também. match_knowledge_base_chunks(uuid,vector,int) tem o mesmo problema
-- de p_org_id cru, vazando conteúdo de negócio (RAG) em vez de credencial.

REVOKE ALL ON FUNCTION public.get_ai_vault_secret(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_vault_secret(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_ai_agent_key(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_agent_key(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_mcp_server_key(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_mcp_server_key(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_http_tool_credential_secret(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_http_tool_credential_secret(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.create_ai_vault_secret(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_ai_vault_secret(text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) TO service_role;
