// Constantes da API pública mostradas na tela "API e Integrações" e usadas pelos
// gerados de exemplo (cURL/Postman/N8N). Nada aqui é segredo.

/** URL base pública do gateway (Cloudflare -> Edge Function api-v1). */
export const API_BASE_URL = 'https://api.dizpara.com/v1'

/** Prefixo de todo token (`dzp_live_` + 64 hex). Os 8 primeiros hex ficam visíveis na lista. */
export const TOKEN_PREFIX = 'dzp_live_'

/**
 * Valor que aparece nos exemplos da documentação no lugar do token. De propósito
 * NÃO é hexadecimal: ninguém consegue confundir com um token real nem o gateway
 * aceitaria (`^dzp_live_[0-9a-f]{64}$`).
 */
export const TOKEN_PLACEHOLDER = 'dzp_live_SEU_TOKEN'

/** Prefixo dos segredos de assinatura de webhook. */
export const WEBHOOK_SECRET_PREFIX = 'whsec_'

/** Exemplo fixo de Idempotency-Key nos snippets (o integrador gera um novo por operação). */
export const IDEMPOTENCY_EXAMPLE_KEY = '5b1e0d0e-6a63-4c1a-8a36-5e5d9a1b0c2f'

/** Tolerância recomendada pro timestamp da assinatura de webhook (anti-replay). */
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300

/** Tamanho de página da lista de entregas de um endpoint. */
export const DELIVERIES_PAGE_SIZE = 25

// ─── MCP (Plano 3/N) ────────────────────────────────────────────────────────

/**
 * URL pública do servidor MCP. Subdomínio configurado no Cloudflare (Fase 8, 2026-10-21):
 * registro A proxied + Transform Rules (reescreve /, /v1*, /oauth/*, /.well-known/* para
 * /functions/v1/mcp-v1 e injeta x-app-key=MCP_EDGE_SECRET) + domínio registrado no Easypanel
 * (Traefik, cert Let's Encrypt próprio). Provado ao vivo ponta a ponta (tools/list e
 * tools/call reais via esta URL, com Bearer de uma conexão MCP real).
 */
export const MCP_BASE_URL = 'https://mcp.dizpara.com'

/** Prefixo de toda conexão MCP (`dzp_mcp_` + 64 hex) -- distinto de `dzp_live_` (API REST). */
export const MCP_TOKEN_PREFIX = 'dzp_mcp_'

/** Placeholder não hexadecimal pros exemplos de conexão (nunca aceito pelo gateway). */
export const MCP_TOKEN_PLACEHOLDER = 'dzp_mcp_SEU_TOKEN'
