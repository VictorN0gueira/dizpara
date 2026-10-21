// Endpoints OAuth 2.1 do servidor MCP (mcp-v1): Dynamic Client Registration (RFC 7591), Protected
// Resource Metadata (RFC 9728), Authorization Server Metadata (RFC 8414), o fluxo de autorização
// com PKCE obrigatório (authorization_code + refresh_token rotativo) e revogação (RFC 7009).
// Plano 3/N (docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md, Task 3).
//
// TERCEIRO FORMATO DE RESPOSTA deste projeto (além do envelope {data,error,meta} da API REST e do
// envelope JSON-RPC 2.0 do restante do gateway MCP, _shared/mcp/gateway.ts): toda resposta OAUTH
// segue RFC 6749 §5.2 -- sucesso é o shape específico de cada endpoint (ex.: {access_token,...} em
// /oauth/token), erro é SEMPRE o literal `{ error: string, error_description?: string }` com
// `Content-Type: application/json`. NUNCA misture os três formatos -- um erro aqui nunca tem
// {data,error,meta} nem {jsonrpc,...}.
//
// CONTENT-TYPE de /oauth/token e /oauth/revoke (decisão própria desta task -- não estava no texto
// literal do brief original do plano): aceitam TANTO `application/x-www-form-urlencoded` (RFC 6749
// §3.2 / RFC 7009 §2.1 -- o formato PRIMÁRIO que QUALQUER implementação de cliente OAuth de
// mercado manda por padrão: bibliotecas padrão, ChatGPT, Claude.ai) QUANTO `application/json`
// (aceito como conveniência). O Content-Type do request decide qual parser rodar; sem um
// reconhecido, tenta urlencoded (nunca lança por isso -- a ausência de campos obrigatórios vira
// invalid_request no handler, não um erro de parsing). `/oauth/register` (RFC 7591, DCR) é SEMPRE
// JSON -- não é um formulário, nunca aceita urlencoded.
//
// PKCE: a verificação AUTORITATIVA roda dentro de `redeem_mcp_authorization_code` (migration 620,
// service_role, sob `FOR UPDATE` na mesma transação que marca o código como usado) -- não há
// pré-checagem de PKCE aqui com `verifyPkce` (pkce.ts). Fazer isso exigiria ler o code_challenge
// armazenado em `mcp_oauth_authorization_codes` (tabela sem policy, só service_role) ANTES de
// chamar a RPC, duplicando um SELECT que ela já faz atomicamente e abrindo espaço pra pré-checagem
// e a checagem real divergirem no futuro. `isValidCodeChallengeMethod` (pkce.ts) É usada abaixo,
// em /oauth/authorize: é uma checagem puramente sintática (o método é literalmente "S256"?), sem
// round-trip ao banco, que barra um client mal-configurado antes de qualquer redirect.
//
// frontendBaseUrl(): a tela de consentimento (/mcp/autorizar, Task 5) é servida pelo FRONTEND, não
// por esta Edge Function. `app.dizpara.com` NÃO é esse domínio -- ele só existe na allowlist de
// CORS (ALLOWED_BROWSER_ORIGINS, gateway.ts / _shared/cors.ts) como origem aceita, defensivo/
// legado; o app real roda em `https://dizpara.com` (docs/runbooks/deploy-frontend-easypanel.md:38,
// achado ao vivo no deploy do Bloco 10 da Fase 3, 2026-09-26: "app.dizpara.com não existe/não
// resolve por DNS"). Seguimos o MESMO padrão já usado por `create-checkout-session/index.ts` e
// `create-portal-session/index.ts` (ambos documentados em docs/ENV.md): lê de `APP_URL` com
// fallback pro domínio real -- nunca hardcoda `app.dizpara.com`.
//
// NORMALIZAÇÃO DE PATH: mesmo raciocínio de `normalizePath` (_shared/api/router.ts), adaptado pro
// nome desta função (mcp-v1 em vez de api-v1) -- ver `normalizeOAuthPath` abaixo. A forma final,
// depois da Fase 8 (supabase/config.toml): `https://mcp.dizpara.com/v1/...` -> Cloudflare ->
// `/functions/v1/mcp-v1/...`; até lá, os testes batem direto na origem com o path completo.

import { parseJsonObject, readBodyText } from '../api/http.ts'
import { ApiError, type SupabaseLike } from '../api/types.ts'
import { isValidCodeChallengeMethod } from './pkce.ts'

const FRONTEND_CONSENT_PATH = '/mcp/autorizar'

/**
 * Lida em RUNTIME (dentro do handler, nunca num `const` de módulo) -- mesmo padrão já usado por
 * `create-checkout-session/index.ts`/`create-portal-session/index.ts` (docs/ENV.md) pro mesmo
 * `APP_URL`. Ler em runtime, não no load do módulo, é o que permite um teste trocar a env var por
 * requisição sem precisar reimportar o módulo.
 */
function frontendBaseUrl(): string {
  return Deno.env.get('APP_URL') ?? 'https://dizpara.com'
}

const OAUTH_PATHS: ReadonlySet<string> = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/oauth/authorize',
  '/oauth/token',
  '/oauth/revoke',
])

// CORS (Important #1, revisão final de segurança do Plano 3/N): diferente do resto do gateway MCP
// (cliente servidor-a-servidor, nunca navegador -- gateway.ts/assertAllowedOrigin), estes 6
// endpoints são, por DESENHO, alvo de DCR aberto pra clientes de TERCEIROS (Claude.ai, ChatGPT,
// Cursor, n8n) -- um cliente OAuth público (PKCE) pode legitimamente trocar o code por token via
// fetch() do navegador do usuário, e sem este header o preflight/fetch falharia mesmo com a chave
// de borda e o PKCE corretos (risco real: Claude.ai fazendo a troca code->token client-side).
// "*" (em vez de refletir o Origin da requisição) é seguro aqui porque nenhuma destas rotas usa
// cookie de sessão/credencial implícita -- a autenticação é por posse de code/token no corpo/
// query -- e mais simples que refletir (sem precisar passar `req` por cada helper deste arquivo).
// NUNCA acompanhar de `Access-Control-Allow-Credentials: true` (incompatível com "*", e
// desnecessário aqui). A segurança de cada endpoint nunca dependeu de Origin (PKCE + validação de
// client/redirect_uri + posse de code/token, ver cabeçalho do arquivo) -- isto só destrava o
// navegador de um cliente de terceiro, não abre superfície nova.
const OAUTH_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
}

const OAUTH_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...OAUTH_CORS_HEADERS,
}

/**
 * Preflight (OPTIONS) de um path OAuth -- gateway.ts despacha pra cá quando isOAuthPath(pathname)
 * (achado Important #1). Diferente do preflight genérico do resto do gateway (só `Allow`, sem
 * CORS: cliente MCP normal não é navegador), aqui o browser de um cliente OAuth PRECISA dos 3
 * headers de preflight pra liberar a requisição real. `GET, POST` cobre os 6 paths (GET pros
 * .well-known/authorize, POST pros demais) -- listar os 2 pra TODOS é mais simples que diferenciar
 * por rota, e não é um risco: um método a mais no preflight não libera nada que a requisição real
 * não recusasse de qualquer forma (405 de methodNotAllowed). `Content-Type` cobre o POST de
 * /oauth/token e /oauth/register; `Authorization`, requisições futuras de um cliente OAuth web
 * (nenhuma destas 6 rotas exige Bearer hoje, mas não custa liberar o header).
 */
export function handleOAuthPreflight(requestId: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...OAUTH_CORS_HEADERS,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'X-Request-Id': requestId,
    },
  })
}

/**
 * Remove o prefixo de infraestrutura -- o runtime pode entregar o path com ou sem
 * `/functions/v1`, com ou sem `/mcp-v1`, e com ou sem `/v1` (a forma final depois da Fase 8).
 * Aceita todas essas formas, igual ao gateway REST (`normalizePath`, _shared/api/router.ts).
 */
function normalizeOAuthPath(pathname: string): string {
  let p = pathname
  p = p.replace(/^\/functions\/v1/, '')
  p = p.replace(/^\/mcp-v1(?=\/|$)/, '')
  p = p.replace(/^\/v1(?=\/|$)/, '')
  if (p.length > 1) p = p.replace(/\/+$/, '')
  return p === '' ? '/' : p
}

/** `true` pros 6 paths OAuth/.well-known deste gateway -- gateway.ts usa isto pra desviar do pipeline JSON-RPC. */
export function isOAuthPath(pathname: string): boolean {
  return OAUTH_PATHS.has(normalizeOAuthPath(pathname))
}

function oauthError(
  status: number,
  error: string,
  description?: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const body: Record<string, unknown> = { error }
  if (description) body.error_description = description
  return new Response(JSON.stringify(body), { status, headers: { ...OAUTH_HEADERS, ...extraHeaders } })
}

function oauthJson(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...OAUTH_HEADERS, ...extraHeaders } })
}

function methodNotAllowed(allow: string[]): Response {
  return oauthError(405, 'invalid_request', `Método não permitido. Use ${allow.join(', ')}.`, { Allow: allow.join(', ') })
}

// ── rate limit de /oauth/token e /oauth/authorize (Important, revisão de segurança 2026-10-21) ──
//
// A única proteção que essas duas rotas tinham antes era a chave de borda estática (x-app-key),
// que não é por-cliente/IP: qualquer um com ela poderia martelar sem limite, forçando um
// `SELECT ... FOR UPDATE` por tentativa nas tabelas de código/refresh (migration 620). A entropia
// de 256 bits do code/refresh_token já torna ADIVINHAÇÃO inviável (Review Focus #1-#4 continuam
// intactos) -- isto é defesa contra EXAUSTÃO DE RECURSOS, não contra roubo de credencial.
//
// Reusa `check_rate_limit` (migration 116, GRANT a service_role já concedido) -- o MESMO contador
// atômico que `register_mcp_oauth_client` já usa internamente pro rate limit do DCR; NUNCA uma
// implementação nova, e a migration 620 (já revisada/aprovada/dry-run 82/82) não é tocada.
//
// Chave por `client_id`, nunca por IP: o Edge Function não resolve IP de forma confiável atrás do
// Cloudflare, e `client_id` já é o identificador natural do RFC 7591. Teto GENEROSO de propósito:
// um único `client_id` de DCR (ex. "Claude.ai", "n8n") pode ser compartilhado por MUITAS
// orgs/usuários diferentes da DizPara ao mesmo tempo -- o volume legítimo escala com o número de
// conexões ativas daquele client, não com 1 usuário só.
const TOKEN_RATE_LIMIT_MAX = 90
const TOKEN_RATE_LIMIT_WINDOW_SECONDS = 300
const AUTHORIZE_RATE_LIMIT_MAX = 90
const AUTHORIZE_RATE_LIMIT_WINDOW_SECONDS = 300

// ── rate limit por IP de /oauth/register (Minor, revisão final de segurança -- decisão do dono:
// implementar AGORA, camada ADICIONAL ao balde GLOBAL que register_mcp_oauth_client já aplica
// internamente (check_rate_limit('mcp_oauth_register:global', 20, 3600), migration 620, NÃO
// tocada aqui -- já revisada/aprovada/dry-run 82/82). Reusa o MESMO checkOAuthRateLimit acima
// (check_rate_limit, migration 116) -- nunca uma implementação nova.
//
// Por IP, não por client_id (diferente de /oauth/token e /oauth/authorize acima): DCR não tem um
// client_id ainda -- é exatamente o que esta chamada está CRIANDO. `cf-connecting-ip` é o header
// padrão do Cloudflare, sempre presente na frente deste gateway em produção (mesma convenção já
// estabelecida em todo o projeto pra "IP real do visitante atrás do Cloudflare" -- ver
// auth-login/auth-signup/auth-forgot/accept-invite/record-terms-acceptance/track, etc.).
//
// Teto bem mais apertado que o global (20/h): um client real só precisa se registrar 1 vez; 5/h dá
// folga generosa pra desenvolvimento/retry sem permitir que um único IP esgote o balde global
// sozinho ou gere lixo de clients sem uso real.
//
// LIMITAÇÃO CONHECIDA (confirmada na confirmação escopada final de segurança, 2026-10-21): este
// limite só produz proteção real DEPOIS que a Fase 8 (mcp.dizpara.com atrás do Cloudflare, ainda
// pendente do dono) existir. Enquanto o gateway for acessado direto-à-origem (topologia atual),
// `cf-connecting-ip` é só um header HTTP comum chegando SEM normalização -- nada reescreve esse
// valor antes do Deno runtime, então um atacante batendo na origem pode mandar um `cf-connecting-ip`
// diferente a cada chamada e cair sempre num balde novo, tornando este limite um no-op completo.
// Isso NÃO piora nada (o balde GLOBAL de 20/h da RPC, migration 620, continua sendo o único piso
// real de proteção hoje) e começa a funcionar sozinho assim que o Cloudflare passar a reescrever
// este header de verdade (mesmo comportamento já usado com segurança por auth-login/auth-signup/
// etc. no resto do projeto, que JÁ está atrás do Cloudflare). Não remover este limite achando que é
// inútil -- ele é defesa em profundidade adiada, não quebrada; só fica efetivo com a Fase 8.
const REGISTER_IP_RATE_LIMIT_MAX = 5
const REGISTER_IP_RATE_LIMIT_WINDOW_SECONDS = 3600

/**
 * `null` quando a chamada pode seguir; a Response pronta (429 ou 503) quando deve parar aqui.
 * Fail-CLOSED na dúvida (erro de RPC = nega) -- mesmo padrão de todo outro ponto deste arquivo que
 * trata falha de infra (finishTokenExchange/handleAuthorize/handleRevoke): nunca "segue sem
 * ritmo" aqui, porque ritmo é exatamente a defesa que está sendo aplicada.
 */
async function checkOAuthRateLimit(
  sb: SupabaseLike,
  key: string,
  max: number,
  windowSeconds: number,
): Promise<Response | null> {
  const { data, error } = await sb.rpc('check_rate_limit', { p_key: key, p_max: max, p_window_seconds: windowSeconds })
  if (error) {
    console.error('[mcp-v1] check_rate_limit (OAuth) falhou:', error.message)
    return oauthError(503, 'server_error', 'Não foi possível processar a solicitação agora. Tente novamente.')
  }
  if (data !== true) {
    // 'slow_down': não é um erro OAuth padrão pra este endpoint (RFC 6749 não define um código
    // específico de rate limit), mas é reconhecido na família OAuth (RFC 8628 §3.5) e comunica a
    // intenção melhor que forçar um dos códigos "de negócio" (ex. invalid_grant sugeriria que a
    // credencial está errada, não que o volume está). Retry-After só com o tamanho da janela (o
    // `check_rate_limit` booleano de migration 116 não devolve o tempo exato de reset, diferente
    // de `api_check_rate_limits`/_shared/api/rate-limit.ts -- aproximação aceitável aqui).
    return oauthError(429, 'slow_down', 'Muitas tentativas. Aguarde alguns minutos e tente novamente.', {
      'Retry-After': String(windowSeconds),
    })
  }
  return null
}

/**
 * Despacha pelos 6 paths OAuth/.well-known. Cada handler faz a PRÓPRIA validação de método/corpo
 * (nunca passa pelo parsing JSON-RPC). Chamada por gateway.ts logo depois de `verifyEdgeKey` +
 * `assertAllowedOrigin` -- a chave de borda já foi exigida, mas NENHUMA destas rotas passa por
 * `extractBearerToken`/`authenticateToken`: DCR e /oauth/authorize são pré-login por natureza (o
 * cliente MCP ainda não tem credencial nenhuma quando os chama); /oauth/token e /oauth/revoke
 * autenticam por posse criptográfica do code/refresh/access token, não por sessão de usuário.
 */
export async function handleOAuthRoute(sb: SupabaseLike, req: Request, url: URL, mcpBaseUrl: string): Promise<Response> {
  const path = normalizeOAuthPath(url.pathname)
  switch (path) {
    case '/.well-known/oauth-protected-resource':
      return req.method === 'GET' ? handleProtectedResourceMetadata(mcpBaseUrl) : methodNotAllowed(['GET'])
    case '/.well-known/oauth-authorization-server':
      return req.method === 'GET' ? handleAuthorizationServerMetadata(mcpBaseUrl) : methodNotAllowed(['GET'])
    case '/oauth/register':
      return req.method === 'POST' ? await handleRegister(sb, req) : methodNotAllowed(['POST'])
    case '/oauth/authorize':
      return req.method === 'GET' ? await handleAuthorize(sb, url) : methodNotAllowed(['GET'])
    case '/oauth/token':
      return req.method === 'POST' ? await handleToken(sb, req) : methodNotAllowed(['POST'])
    case '/oauth/revoke':
      return req.method === 'POST' ? await handleRevoke(sb, req) : methodNotAllowed(['POST'])
    default:
      // isOAuthPath já filtrou -- só chegaria aqui se um path fosse adicionado a um dos dois sem
      // o outro (bug de programação), nunca em uso normal.
      return oauthError(404, 'invalid_request', 'Rota OAuth desconhecida.')
  }
}

// ── RFC 9728 (Protected Resource Metadata) + RFC 8414 (Authorization Server Metadata) ──────────
// Só GET, sem autenticação nenhuma -- são os documentos que um cliente MCP busca ANTES de ter
// qualquer credencial, pra descobrir onde ficam os outros endpoints.

function handleProtectedResourceMetadata(mcpBaseUrl: string): Response {
  return oauthJson(200, {
    resource: mcpBaseUrl,
    authorization_servers: [mcpBaseUrl],
    bearer_methods_supported: ['header'],
  })
}

function handleAuthorizationServerMetadata(mcpBaseUrl: string): Response {
  return oauthJson(200, {
    issuer: mcpBaseUrl,
    authorization_endpoint: `${mcpBaseUrl}/oauth/authorize`,
    token_endpoint: `${mcpBaseUrl}/oauth/token`,
    revocation_endpoint: `${mcpBaseUrl}/oauth/revoke`,
    registration_endpoint: `${mcpBaseUrl}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  })
}

// ── RFC 7591 (Dynamic Client Registration) -- sempre JSON, aberto (sem auth), só rate limit ────

async function handleRegister(sb: SupabaseLike, req: Request): Promise<Response> {
  let body: Record<string, unknown>
  try {
    body = parseJsonObject(await readBodyText(req))
  } catch (e) {
    return oauthError(400, 'invalid_client_metadata', e instanceof ApiError ? e.message : 'Corpo inválido.')
  }
  const clientName = body.client_name
  const redirectUris = body.redirect_uris
  // Checagem rasa de FORMATO (tipo/presença) só -- o formato de cada URI em si (https/localhost,
  // sem fragmento) e o teto de quantidade são validados por inteiro dentro da RPC
  // (_mcp_oauth_valid_redirect_uri, migration 620); não duplicamos essa lógica aqui.
  if (
    typeof clientName !== 'string' ||
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    !redirectUris.every((u) => typeof u === 'string')
  ) {
    return oauthError(400, 'invalid_client_metadata', 'client_name (string) e redirect_uris (array de strings, ao menos um) são obrigatórios.')
  }

  // Rate limit por IP (Minor, revisão final de segurança do Plano 3/N -- ver comentário de
  // REGISTER_IP_RATE_LIMIT_MAX acima), DEPOIS da checagem de formato (sem custo nenhum: puramente
  // sync, nunca toca o banco) e ANTES da RPC de verdade -- um corpo malformado nunca gasta a chave
  // de rate limit de ninguém, só uma tentativa de DCR com formato válido conta. Header ausente cai
  // num balde COMPARTILHADO ('unknown'), nunca pula a checagem -- mesmo raciocínio do fallback
  // coalesce(auth.uid()::text, 'anon') em mcp_oauth_client_allows_redirect/621: um balde só
  // compartilhado por quem não manda o header, nunca "sem IP, sem limite".
  const clientIp = req.headers.get('cf-connecting-ip') ?? 'unknown'
  const limited = await checkOAuthRateLimit(
    sb,
    `mcp_oauth_register_ip:${clientIp}`,
    REGISTER_IP_RATE_LIMIT_MAX,
    REGISTER_IP_RATE_LIMIT_WINDOW_SECONDS,
  )
  if (limited) return limited

  const { data, error } = await sb.rpc('register_mcp_oauth_client', {
    p_client_name: clientName,
    p_redirect_uris: redirectUris,
  })
  if (error) {
    // '54000' (program_limit_exceeded): o ERRCODE que register_mcp_oauth_client usa de propósito
    // pro rate limit (migration 620) -- 429 avisa "tente de novo mais tarde" em vez do 400
    // genérico de metadado inválido, que sugeriria (errado) que client_name/redirect_uris em si
    // têm problema.
    if (error.code === '54000') return oauthError(429, 'invalid_client_metadata', error.message)
    // 'P0001' (raise_exception): o SQLSTATE PADRÃO que o Postgres usa pra todo `RAISE EXCEPTION`
    // SEM `USING ERRCODE` explícito -- é exatamente o caminho das 3 validações de negócio reais da
    // RPC (nome fora do tamanho, sem redirect_uris, redirect_uri mal formado; migration 620). SÓ
    // '54000'/'P0001' são esperados aqui -- qualquer OUTRO código (conexão caiu, timeout, etc.) é
    // falha de INFRA, não um problema nos metadados do client: vira 503 genérico, igual aos outros
    // 3 handlers deste arquivo (finishTokenExchange/handleAuthorize/handleRevoke), e NUNCA ecoa
    // `error.message` bruto (poderia citar detalhe interno de conexão/banco).
    if (error.code === 'P0001') return oauthError(400, 'invalid_client_metadata', error.message)
    console.error('[mcp-v1] register_mcp_oauth_client falhou (infra):', error.message)
    return oauthError(503, 'server_error', 'Não foi possível registrar o cliente agora. Tente novamente.')
  }
  // `data` já é exatamente {client_id, client_name, redirect_uris, token_endpoint_auth_method}
  // (o jsonb que a RPC devolve) -- repassado tal qual, RFC 7591 não pede mais nada.
  return oauthJson(201, data)
}

// ── /oauth/authorize: valida e redireciona pra tela de consentimento do FRONTEND (Task 5) ──────

async function handleAuthorize(sb: SupabaseLike, url: URL): Promise<Response> {
  const q = url.searchParams
  const clientId = q.get('client_id')
  const redirectUri = q.get('redirect_uri')
  const codeChallenge = q.get('code_challenge')
  const codeChallengeMethod = q.get('code_challenge_method')
  const resource = q.get('resource')
  const responseType = q.get('response_type')
  const scope = q.get('scope')
  const state = q.get('state')

  // client_id/redirect_uri ausentes: sem um client_id pra consultar, não há COMO confirmar que o
  // redirect_uri é legítimo -- erro renderizado aqui mesmo, nunca um redirect "na esperança".
  if (!clientId || !redirectUri) {
    return oauthError(400, 'invalid_request', 'client_id e redirect_uri são obrigatórios.')
  }
  if (responseType !== null && responseType !== 'code') {
    return oauthError(400, 'unsupported_response_type', 'Este servidor só suporta response_type=code.')
  }

  // Correspondência EXATA, nunca por prefixo (Global Constraints do plano, "Open Redirection"):
  // client_id desconhecido OU redirect_uri que não é um elemento LITERAL do array registrado
  // nunca geram um redirect, mesmo pra um destino que parece legítimo.
  const { data: client, error } = await sb
    .from('mcp_oauth_clients')
    .select('redirect_uris')
    .eq('client_id', clientId)
    .maybeSingle()
  if (error) {
    console.error('[mcp-v1] leitura de mcp_oauth_clients falhou:', error.message)
    return oauthError(503, 'server_error', 'Não foi possível validar o cliente agora. Tente novamente.')
  }
  const registeredRedirects: unknown = client?.redirect_uris
  if (!Array.isArray(registeredRedirects) || !registeredRedirects.includes(redirectUri)) {
    return oauthError(400, 'invalid_request', 'client_id ou redirect_uri inválido.')
  }

  // Rate limit por client_id (Important, revisão de segurança -- ver comentário de
  // TOKEN_RATE_LIMIT_MAX acima), SÓ depois de confirmar que o client existe de verdade: checar
  // ANTES daria a qualquer um uma chave de rate limit livre inventando client_id à vontade.
  // Estourou -> erro JSON, NUNCA redireciona (mesmo princípio já estabelecido abaixo: só o único
  // caminho de sucesso totalmente validado monta o Response de redirect).
  const limited = await checkOAuthRateLimit(sb, `mcp_oauth_authorize:${clientId}`, AUTHORIZE_RATE_LIMIT_MAX, AUTHORIZE_RATE_LIMIT_WINDOW_SECONDS)
  if (limited) return limited

  // PKCE obrigatório, sempre S256 (Global Constraints do plano, "Authorization Code Protection"):
  // igual ao redirect_uri acima, uma falha AQUI também NUNCA redireciona -- o brief deste plano
  // escolhe JSON 400 por simplicidade (não há UI própria do backend) pra QUALQUER falha de
  // /oauth/authorize, não só as anteriores a esta checagem.
  if (!codeChallenge || codeChallengeMethod === null || !isValidCodeChallengeMethod(codeChallengeMethod)) {
    return oauthError(400, 'invalid_request', 'code_challenge e code_challenge_method=S256 são obrigatórios (PKCE, OAuth 2.1).')
  }

  // RFC 8707 (resource indicator): obrigatório em /authorize E /token (Global Constraints do
  // plano) -- identifica a URI canônica do servidor MCP ao qual este access_token vai se aplicar.
  if (!resource) {
    return oauthError(400, 'invalid_request', 'resource é obrigatório (RFC 8707).')
  }

  // Tudo validado: redireciona pra tela de consentimento do FRONTEND (Task 5, /mcp/autorizar),
  // repassando TODOS os params que ela precisa pra montar/aprovar a conexão MCP.
  const target = new URL(FRONTEND_CONSENT_PATH, frontendBaseUrl())
  target.searchParams.set('client_id', clientId)
  target.searchParams.set('redirect_uri', redirectUri)
  target.searchParams.set('code_challenge', codeChallenge)
  target.searchParams.set('code_challenge_method', codeChallengeMethod)
  target.searchParams.set('resource', resource)
  if (scope) target.searchParams.set('scope', scope)
  if (state) target.searchParams.set('state', state)

  // Redirect de navegação de página inteira: não PRECISA de CORS (não é lido por fetch() do
  // cliente), mas incluir o header é barato e mantém consistência com o resto deste arquivo
  // (achado Important #1, revisão final de segurança). `Response.redirect` não aceita headers
  // extras -- por isso a construção manual, preservando status 302 e Location.
  return new Response(null, { status: 302, headers: { ...OAUTH_CORS_HEADERS, Location: target.toString() } })
}

// ── /oauth/token: troca authorization_code OU refresh_token por um access_token ─────────────────

async function handleToken(sb: SupabaseLike, req: Request): Promise<Response> {
  let params: Record<string, string>
  try {
    params = await readFormOrJsonBody(req)
  } catch (e) {
    return oauthError(400, 'invalid_request', e instanceof ApiError ? e.message : 'Corpo inválido.')
  }
  // Rate limit por client_id (Important, revisão de segurança -- ver comentário de
  // TOKEN_RATE_LIMIT_MAX acima), ANTES de despachar pro grant handler. client_id ausente cai direto
  // no invalid_request de cada grant handler abaixo SEM nunca tocar a RPC de redeem (nenhum
  // SELECT ... FOR UPDATE acontece) -- não há recurso caro sendo gasto nesse caso, então não há
  // chave nenhuma pra rate-limitar.
  if (params.client_id) {
    const limited = await checkOAuthRateLimit(sb, `mcp_oauth_token:${params.client_id}`, TOKEN_RATE_LIMIT_MAX, TOKEN_RATE_LIMIT_WINDOW_SECONDS)
    if (limited) return limited
  }
  switch (params.grant_type) {
    case 'authorization_code':
      return await handleAuthorizationCodeGrant(sb, params)
    case 'refresh_token':
      return await handleRefreshTokenGrant(sb, params)
    default:
      return oauthError(400, 'unsupported_grant_type', 'grant_type deve ser "authorization_code" ou "refresh_token".')
  }
}

async function handleAuthorizationCodeGrant(sb: SupabaseLike, params: Record<string, string>): Promise<Response> {
  const code = params.code
  const codeVerifier = params.code_verifier
  const clientId = params.client_id
  const redirectUri = params.redirect_uri
  const resource = params.resource
  // resource É OBRIGATÓRIO aqui (RFC 8707, Global Constraints do plano) -- diferente do refresh
  // token abaixo, cuja RPC (redeem_mcp_refresh_token) nem tem esse parâmetro na assinatura.
  if (!code || !codeVerifier || !clientId || !redirectUri || !resource) {
    return oauthError(
      400,
      'invalid_request',
      'code, code_verifier, client_id, redirect_uri e resource são obrigatórios para grant_type=authorization_code.',
    )
  }
  const { data, error } = await sb.rpc('redeem_mcp_authorization_code', {
    p_code: code,
    p_code_verifier: codeVerifier,
    p_client_id: clientId,
    p_redirect_uri: redirectUri,
    p_resource: resource,
  })
  return finishTokenExchange(data, error)
}

async function handleRefreshTokenGrant(sb: SupabaseLike, params: Record<string, string>): Promise<Response> {
  const refreshToken = params.refresh_token
  const clientId = params.client_id
  if (!refreshToken || !clientId) {
    return oauthError(400, 'invalid_request', 'refresh_token e client_id são obrigatórios para grant_type=refresh_token.')
  }
  const { data, error } = await sb.rpc('redeem_mcp_refresh_token', {
    p_refresh_token: refreshToken,
    p_client_id: clientId,
  })
  return finishTokenExchange(data, error)
}

/**
 * Lê o retorno das duas RPCs de troca (redeem_mcp_authorization_code/redeem_mcp_refresh_token):
 * elas NUNCA lançam exceção de negócio (migration 620 -- gotcha real do Postgres documentado no
 * cabeçalho das duas funções: um `RAISE EXCEPTION` desfaria um `UPDATE` de revogação que já tinha
 * rodado na MESMA chamada). Sucesso é um jsonb SEM a chave 'error'; falha é SEMPRE o literal
 * `{error: 'invalid_grant'}`, nunca revela qual campo bateu errado (Review Focus #1/#2/#3/#4 do
 * plano). O `error` do supabase-js (`{data, error}`) só vem populado aqui por falha de INFRA
 * (rede, banco fora do ar) -- isso vira 503, nunca invalid_grant.
 */
function finishTokenExchange(data: unknown, error: { message: string } | null): Response {
  if (error) {
    console.error('[mcp-v1] troca de token OAuth falhou (infra):', error.message)
    return oauthError(503, 'server_error', 'Não foi possível processar a troca agora. Tente novamente.')
  }
  const result = data as Record<string, unknown> | null
  if (!result || typeof result.error === 'string') {
    return oauthError(
      400,
      'invalid_grant',
      'Código, verifier, client_id, redirect_uri, resource ou refresh_token inválidos, expirados ou já usados.',
    )
  }
  return oauthJson(200, result)
}

// ── /oauth/revoke: RFC 7009 ──────────────────────────────────────────────────────────────────────

async function handleRevoke(sb: SupabaseLike, req: Request): Promise<Response> {
  // DECISÃO (revisão de segurança, 2026-10-21): SEM rate limit dedicado aqui, de propósito --
  // diferente de /oauth/token e /oauth/authorize. RFC 7009 não exige `client_id` no corpo de
  // revoke, e nem `revoke_mcp_oauth_token` nem este handler leem esse campo -- não há uma chave
  // natural de rate limit pra usar sem inventar uma dimensão de identidade que o protocolo não
  // pede. Também é o endpoint de MENOR risco dos três: sempre devolve 200 (RFC 7009 §2.2), nunca
  // revela se o token existia, e o efeito colateral (2 UPDATEs por hash, sem FOR UPDATE, em
  // tabelas de bookkeeping pequenas) é bem mais barato que o SELECT ... FOR UPDATE + geração de
  // token novo de /oauth/token.
  let params: Record<string, string>
  try {
    params = await readFormOrJsonBody(req)
  } catch (e) {
    return oauthError(400, 'invalid_request', e instanceof ApiError ? e.message : 'Corpo inválido.')
  }
  const token = params.token
  // RFC 7009 §2.1: "token" é o único parâmetro obrigatório. Isso é erro de PROTOCOLO (parâmetro
  // ausente) -- diferente de "token desconhecido", que a RPC abaixo sempre trata como sucesso
  // (200 vazio), nunca erro, por desenho do próprio RFC (§2.2).
  if (!token) {
    return oauthError(400, 'invalid_request', 'O parâmetro token é obrigatório.')
  }
  const { error } = await sb.rpc('revoke_mcp_oauth_token', {
    p_token: token,
    p_token_type_hint: params.token_type_hint ?? null,
  })
  if (error) {
    console.error('[mcp-v1] revoke_mcp_oauth_token falhou (infra):', error.message)
    return oauthError(503, 'server_error', 'Não foi possível revogar o token agora. Tente novamente.')
  }
  return new Response(null, { status: 200, headers: OAUTH_HEADERS })
}

// ── leitura de corpo: application/x-www-form-urlencoded (primário) OU application/json ──────────

/**
 * /oauth/token e /oauth/revoke aceitam os dois formatos -- ver decisão no cabeçalho do arquivo.
 * Decide pelo Content-Type; sem um reconhecido, tenta urlencoded (nunca lança por isso -- a
 * ausência de campos obrigatórios vira invalid_request no handler chamador, não um erro de
 * parsing aqui). Valores não-string de um corpo JSON são ignorados (um grant_type que seja
 * number/array nunca "por acidente" vira um grant_type válido via coerção implícita).
 */
async function readFormOrJsonBody(req: Request): Promise<Record<string, string>> {
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase()
  const raw = await readBodyText(req)
  if (contentType.includes('application/json')) {
    const parsed = parseJsonObject(raw)
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') out[key] = value
    }
    return out
  }
  const out: Record<string, string> = {}
  for (const [key, value] of new URLSearchParams(raw)) out[key] = value
  return out
}
