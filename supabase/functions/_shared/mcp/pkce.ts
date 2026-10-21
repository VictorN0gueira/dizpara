// PKCE (RFC 7636), método S256: primitivo isolado de verificação verifier↔challenge, usado pelo
// fluxo OAuth do servidor MCP (oauth.ts, Plano 3/N).
//
// A verificação AUTORITATIVA de verdade acontece DENTRO de `redeem_mcp_authorization_code`
// (migration 620, service_role): a RPC recalcula BASE64URL(SHA256(code_verifier)) e compara
// contra o `code_challenge` gravado, sob `FOR UPDATE` na MESMA transação que marca o código como
// usado -- é a única fonte de verdade para essa comparação.
//
// DECISÃO (Task 3, docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md): `oauth.ts` NÃO
// usa `verifyPkce` como pré-checagem antes de chamar `redeem_mcp_authorization_code` em
// /oauth/token. Fazer isso exigiria uma leitura direta extra em `mcp_oauth_authorization_codes`
// (tabela sem nenhuma policy de RLS, só `service_role` lê) para obter o `code_challenge`
// armazenado ANTES do redeem -- duplicando um `SELECT ... FOR UPDATE` que a RPC já faz
// atomicamente, e abrindo espaço para a pré-checagem e a checagem real divergirem no futuro (ex.:
// um bug corrigido só de um lado). A RPC continua sendo a ÚNICA fonte de verdade.
//
// `isValidCodeChallengeMethod` É usada em /oauth/authorize: valida `code_challenge_method=S256`
// da query ANTES de redirecionar -- checagem puramente sintática (o método é literalmente
// "S256"?), sem round-trip ao banco, que barra um client mal-configurado antes de qualquer
// redirect.

/** `BASE64URL(SHA256(verifier)) === challenge`? (RFC 7636 §4.6). */
export async function verifyPkce(verifier: string, challenge: string): Promise<boolean> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64UrlFromBytes(new Uint8Array(digest)) === challenge
}

/** Type guard: só aceita o literal "S256" (OAuth 2.1 não permite mais "plain"). */
export function isValidCodeChallengeMethod(method: string): method is 'S256' {
  return method === 'S256'
}

/**
 * Bytes -> base64url sem padding. MESMO algoritmo do `b64urlEncode` privado de
 * `_shared/api/http.ts`, mas aquele opera numa STRING DE TEXTO via `btoa` direto -- aqui a
 * entrada é o digest SHA-256 em bytes crus, então primeiro convertemos para uma "binary string"
 * (um char por byte) antes de aplicar o mesmo `btoa` + troca de alfabeto + remoção de padding.
 */
function base64UrlFromBytes(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
