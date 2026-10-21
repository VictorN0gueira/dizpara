import { z } from 'zod'

// Contratos de resposta das RPCs da API pública (migrations 567 e 569). As RPCs
// devolvem jsonb/TABLE sem tipo gerado em database.ts, então tudo que entra no
// frontend é validado em runtime: dado externo nunca é confiável, e uma resposta
// fora do formato vira erro tratado em vez de um `undefined.map` na tela.

const timestamp = z.string()

// `suspended` = o banco ainda guarda o token como ativo, mas a API o recusa: o dono saiu da
// organização, perdeu a permissão de gerir tokens, ficou sem escopo efetivo ou o plano caiu
// abaixo da quantidade de tokens (migration 581). Reverte sozinho se o motivo some.
export const apiTokenStatusSchema = z.enum(['active', 'suspended', 'expired', 'revoked'])
export type ApiTokenStatus = z.infer<typeof apiTokenStatusSchema>

export const apiTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  token_prefix: z.string(),
  scopes: z.array(z.string()),
  expires_at: timestamp.nullable(),
  last_used_at: timestamp.nullable(),
  created_at: timestamp,
  created_by: z.string().nullable(),
  created_by_name: z.string().nullable(),
  revoked_at: timestamp.nullable(),
  revoked_by: z.string().nullable(),
  status: apiTokenStatusSchema,
})
export type ApiToken = z.infer<typeof apiTokenSchema>

export const apiTokenListSchema = z.array(apiTokenSchema)

/** Resposta de create_api_token. `token` é o ÚNICO momento em que o segredo existe em claro. */
export const createdApiTokenSchema = z.object({
  id: z.string(),
  token: z.string(),
  token_prefix: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  expires_at: timestamp.nullable(),
  organization_id: z.string(),
})
export type CreatedApiToken = z.infer<typeof createdApiTokenSchema>

export const grantableScopesSchema = z.array(z.string())

export const webhookStatusSchema = z.enum(['active', 'paused', 'disabled'])
export type WebhookStatus = z.infer<typeof webhookStatusSchema>

export const webhookEndpointSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  events: z.array(z.string()),
  status: webhookStatusSchema,
  consecutive_failures: z.number(),
  last_success_at: timestamp.nullable(),
  last_failure_at: timestamp.nullable(),
  disabled_at: timestamp.nullable(),
  disabled_reason: z.string().nullable(),
  created_at: timestamp,
  created_by: z.string().nullable(),
  created_by_name: z.string().nullable(),
  // bigint no Postgres: o PostgREST devolve número (contagem limitada a 1000).
  open_deliveries: z.number(),
  // Endpoint "ativo" que não entrega nada: plan_limit | creator_missing | export_permission
  // (migration 581). Opcional: respostas antigas/mockadas não trazem o campo.
  delivery_blocked_reason: z.string().nullable().optional(),
})
export type WebhookEndpoint = z.infer<typeof webhookEndpointSchema>

export const webhookEndpointListSchema = z.array(webhookEndpointSchema)

/** Resposta de create_api_webhook_endpoint. `secret` (whsec_...) só existe nesta resposta. */
export const createdWebhookSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  events: z.array(z.string()),
  status: z.string(),
  secret: z.string(),
})
export type CreatedWebhook = z.infer<typeof createdWebhookSchema>

export const rotatedSecretSchema = z.object({ id: z.string(), secret: z.string() })
export type RotatedSecret = z.infer<typeof rotatedSecretSchema>

export const deliveryStatusSchema = z.enum(['pending', 'delivering', 'delivered', 'exhausted'])
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>

export const webhookDeliverySchema = z.object({
  id: z.string(),
  endpoint_id: z.string(),
  event_type: z.string(),
  status: deliveryStatusSchema,
  attempts: z.number(),
  max_attempts: z.number(),
  next_retry_at: timestamp.nullable(),
  last_attempt_at: timestamp.nullable(),
  response_code: z.number().nullable(),
  response_snippet: z.string().nullable(),
  last_error: z.string().nullable(),
  created_at: timestamp,
  delivered_at: timestamp.nullable(),
})
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>

export const webhookDeliveryListSchema = z.array(webhookDeliverySchema)

/** get_api_webhook_delivery devolve a linha inteira (to_jsonb), inclusive o envelope enviado em `payload`. */
export const webhookDeliveryDetailSchema = webhookDeliverySchema.extend({ payload: z.unknown() })
export type WebhookDeliveryDetail = z.infer<typeof webhookDeliveryDetailSchema>

export const uuidResultSchema = z.string()

// ─── MCP OAuth (Plano 3/N, migration 620) ──────────────────────────────────────

/** Resposta de create_mcp_authorization_code: o authorization_code em claro, só existe nesta resposta. */
export const mcpAuthorizationCodeSchema = z.string()

/** Resposta de mcp_oauth_client_allows_redirect: nunca revela mais do que sim/não. */
export const booleanResultSchema = z.boolean()

// ─── Conexões MCP (Plano 3/N, migration 613) ───────────────────────────────────

/** list_mcp_connections devolve os mesmos 4 estados de list_api_tokens (mesma tabela, kind='mcp'). */
export const mcpConnectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  token_prefix: z.string(),
  scopes: z.array(z.string()),
  status: apiTokenStatusSchema,
  created_at: timestamp,
  expires_at: timestamp.nullable(),
  last_used_at: timestamp.nullable(),
})
export type McpConnection = z.infer<typeof mcpConnectionSchema>

export const mcpConnectionListSchema = z.array(mcpConnectionSchema)

/**
 * Resposta de get_mcp_status: `enabled` é o resultado COMBINADO (global + plano + toggle da
 * org); `org_enabled` isola só o toggle da própria org (distingue "eu desliguei" de "está
 * bloqueado por fora", migration 613).
 */
export const mcpStatusSchema = z.object({
  enabled: z.boolean(),
  org_enabled: z.boolean(),
  limit: z.number(),
  used: z.number(),
  plan: z.string(),
})
export type McpStatus = z.infer<typeof mcpStatusSchema>
