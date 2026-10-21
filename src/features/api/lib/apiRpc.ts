import type { z } from 'zod'
import { supabase } from '@/shared/lib/supabase'
import {
  apiTokenListSchema,
  booleanResultSchema,
  createdApiTokenSchema,
  createdWebhookSchema,
  grantableScopesSchema,
  mcpAuthorizationCodeSchema,
  mcpConnectionListSchema,
  mcpStatusSchema,
  rotatedSecretSchema,
  uuidResultSchema,
  webhookDeliveryDetailSchema,
  webhookDeliveryListSchema,
  webhookEndpointListSchema,
  type ApiToken,
  type CreatedApiToken,
  type CreatedWebhook,
  type McpConnection,
  type McpStatus,
  type RotatedSecret,
  type WebhookDelivery,
  type WebhookDeliveryDetail,
  type WebhookEndpoint,
} from './apiSchemas'

// Camada única de acesso às RPCs da API pública. Sempre `supabase.rpc` (nunca
// functions.invoke): a organização e o ator saem do auth.uid() no banco -- o
// cliente NUNCA envia org_id.
//
// Tipagem: estas RPCs não estão no tipo gerado `Database`, então o estreitamento
// do `supabase.rpc` é feito UMA vez aqui (sem `any`) e toda resposta passa por um
// schema zod antes de chegar à UI.

interface PostgrestErrorShape {
  message?: string
  code?: string
  hint?: string
  details?: string
}

type RpcCaller = (
  fn: string,
  args?: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: PostgrestErrorShape | null }>

// P0001 é o código padrão de `RAISE EXCEPTION`: a mensagem é sempre nossa, em português.
// 42501 (sem permissão), 23514 (limite do plano) e 54000 (rate limit de teste/reenvio)
// também aparecem COM mensagem nativa do Postgres em inglês ("permission denied for
// function...", "new row ... violates check constraint..."), então só mostramos a
// mensagem quando ela é uma das nossas (prefixos abaixo) -- o resto vira genérico.
const ALWAYS_OURS_CODE = 'P0001'
const SHARED_CODES = new Set(['42501', '23514', '54000'])
const OUR_MESSAGE_PREFIX = /^(Você não tem permissão|Não autenticado|Limite de \d|Muitas tentativas)/
const UNAUTHENTICATED = /^Não autenticado/

const GENERIC_MESSAGE = 'Não foi possível concluir a operação. Verifique sua conexão e tente novamente.'
const SESSION_MESSAGE = 'Sua sessão expirou. Entre novamente para continuar.'

export class ApiRpcError extends Error {
  readonly code: string | null
  readonly hint: string | null

  constructor(message: string, code: string | null = null, hint: string | null = null) {
    super(message)
    this.name = 'ApiRpcError'
    this.code = code
    this.hint = hint
  }

  /** Estourou o limite do plano: só o hint dos triggers de contagem (plan_limit_exceeded:<recurso>) conta, nunca um 23514 qualquer. */
  get isPlanLimit(): boolean {
    return this.hint?.startsWith('plan_limit_exceeded') ?? false
  }
}

function isOurMessage(code: string | null, message: string): boolean {
  if (!message) return false
  if (code === ALWAYS_OURS_CODE) return true
  return code !== null && SHARED_CODES.has(code) && OUR_MESSAGE_PREFIX.test(message)
}

export function toApiRpcError(raw: PostgrestErrorShape): ApiRpcError {
  const code = raw.code ?? null
  const hint = raw.hint ?? null
  const message = raw.message ?? ''
  if (UNAUTHENTICATED.test(message)) return new ApiRpcError(SESSION_MESSAGE, code, hint)
  if (isOurMessage(code, message)) return new ApiRpcError(message, code, hint)
  if (code?.startsWith('PGRST3') || /jwt/i.test(message)) return new ApiRpcError(SESSION_MESSAGE, code, hint)
  return new ApiRpcError(GENERIC_MESSAGE, code, hint)
}

/** Texto seguro pra toast: nunca vaza mensagem interna do Postgres/PostgREST. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiRpcError ? error.message : GENERIC_MESSAGE
}

async function callRpc(fn: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await (supabase.rpc as unknown as RpcCaller)(fn, args)
  if (error) throw toApiRpcError(error)
  return data
}

async function rpc<T>(fn: string, args: Record<string, unknown> | undefined, schema: z.ZodType<T>): Promise<T> {
  const data = await callRpc(fn, args)
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new ApiRpcError('Resposta inesperada do servidor. Atualize a página e tente novamente.', 'PARSE')
  }
  return parsed.data
}

/** Remove chaves `undefined`: parâmetro omitido usa o DEFAULT NULL da RPC ("não alterar"). */
function defined(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
}

// ─── tokens ───────────────────────────────────────────────────────────────────

export interface CreateTokenInput {
  name: string
  scopes: readonly string[]
  /** 7, 30, 365 ou null (sem expiração). */
  expiresInDays: number | null
}

export interface UpdateWebhookInput {
  endpointId: string
  name?: string
  url?: string
  events?: readonly string[]
  status?: 'active' | 'paused'
}

export const apiRpc = {
  createToken: (input: CreateTokenInput): Promise<CreatedApiToken> =>
    rpc(
      'create_api_token',
      { p_name: input.name, p_scopes: [...input.scopes], p_expires_in_days: input.expiresInDays },
      createdApiTokenSchema,
    ),

  listTokens: (includeRevoked: boolean): Promise<ApiToken[]> =>
    rpc('list_api_tokens', { p_include_revoked: includeRevoked }, apiTokenListSchema),

  revokeToken: async (tokenId: string): Promise<void> => {
    await callRpc('revoke_api_token', { p_token_id: tokenId })
  },

  listGrantableScopes: (): Promise<string[]> => rpc('list_grantable_api_scopes', undefined, grantableScopesSchema),

  // ─── webhooks ───────────────────────────────────────────────────────────────

  createWebhook: (input: { name: string; url: string; events: readonly string[] }): Promise<CreatedWebhook> =>
    rpc(
      'create_api_webhook_endpoint',
      { p_name: input.name, p_url: input.url, p_events: [...input.events] },
      createdWebhookSchema,
    ),

  updateWebhook: async (input: UpdateWebhookInput): Promise<void> => {
    await callRpc(
      'update_api_webhook_endpoint',
      defined({
        p_endpoint_id: input.endpointId,
        p_name: input.name,
        p_url: input.url,
        p_events: input.events ? [...input.events] : undefined,
        p_status: input.status,
      }),
    )
  },

  rotateWebhookSecret: (endpointId: string): Promise<RotatedSecret> =>
    rpc('rotate_api_webhook_secret', { p_endpoint_id: endpointId }, rotatedSecretSchema),

  deleteWebhook: async (endpointId: string): Promise<void> => {
    await callRpc('delete_api_webhook_endpoint', { p_endpoint_id: endpointId })
  },

  listWebhooks: (): Promise<WebhookEndpoint[]> =>
    rpc('list_api_webhook_endpoints', undefined, webhookEndpointListSchema),

  listDeliveries: (endpointId: string, limit: number, before: string | null): Promise<WebhookDelivery[]> =>
    rpc(
      'list_api_webhook_deliveries',
      defined({ p_endpoint_id: endpointId, p_limit: limit, p_before: before ?? undefined }),
      webhookDeliveryListSchema,
    ),

  getDelivery: (deliveryId: string): Promise<WebhookDeliveryDetail> =>
    rpc('get_api_webhook_delivery', { p_delivery_id: deliveryId }, webhookDeliveryDetailSchema),

  pingWebhook: (endpointId: string): Promise<string> =>
    rpc('ping_api_webhook_endpoint', { p_endpoint_id: endpointId }, uuidResultSchema),

  redeliverWebhook: (deliveryId: string): Promise<string> =>
    rpc('redeliver_api_webhook', { p_delivery_id: deliveryId }, uuidResultSchema),

  // ─── MCP OAuth (Plano 3/N) ────────────────────────────────────────────────────
  // Consumidas pela tela de consentimento /mcp/autorizar (McpConsentPage). Uma
  // conexão MCP é, por baixo, um api_tokens kind='mcp' -- por isso createMcpConnection
  // reaproveita createdApiTokenSchema (mesmo shape de create_api_token) e revokeToken
  // (acima) serve tanto pra revogar um token comum quanto pra limpar uma conexão MCP
  // órfã (revoke_api_token não distingue por kind).

  createMcpConnection: (input: { name: string; scopes: readonly string[]; expiresInDays: number | null }): Promise<CreatedApiToken> =>
    rpc(
      'create_mcp_connection',
      { p_name: input.name, p_scopes: [...input.scopes], p_expires_in_days: input.expiresInDays },
      createdApiTokenSchema,
    ),

  createMcpAuthorizationCode: (input: {
    connectionId: string
    plaintextToken: string
    clientId: string
    redirectUri: string
    codeChallenge: string
    resource?: string
  }): Promise<string> =>
    rpc(
      'create_mcp_authorization_code',
      defined({
        p_connection_id: input.connectionId,
        p_plaintext_token: input.plaintextToken,
        p_client_id: input.clientId,
        p_redirect_uri: input.redirectUri,
        p_code_challenge: input.codeChallenge,
        p_resource: input.resource,
      }),
      mcpAuthorizationCodeSchema,
    ),

  /** mcp_oauth_client_allows_redirect (migration 621) -- correspondência EXATA, nunca por prefixo. Usada antes de redirecionar no fluxo de "Cancelar" (o Open Redirect que a Task 3 fecha no /oauth/authorize não é coberto por essa rota, já que esta tela lê redirect_uri direto da query string). */
  mcpOauthClientAllowsRedirect: (clientId: string, redirectUri: string): Promise<boolean> =>
    rpc('mcp_oauth_client_allows_redirect', { p_client_id: clientId, p_redirect_uri: redirectUri }, booleanResultSchema),

  // ─── Conexões MCP (Plano 3/N, migration 613) ──────────────────────────────────
  // Consumidas pela aba "MCP" de /api (Fase 5). revokeToken (acima) já serve pra
  // revogar uma conexão também (revoke_api_token não distingue por kind).

  listMcpConnections: (includeRevoked: boolean): Promise<McpConnection[]> =>
    rpc('list_mcp_connections', { p_include_revoked: includeRevoked }, mcpConnectionListSchema),

  getMcpStatus: (): Promise<McpStatus> => rpc('get_mcp_status', undefined, mcpStatusSchema),

  setMcpEnabled: async (enabled: boolean): Promise<void> => {
    await callRpc('set_mcp_enabled', { p_enabled: enabled })
  },
}
