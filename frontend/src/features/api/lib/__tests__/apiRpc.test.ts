import { describe, expect, it } from 'vitest'
import { ApiRpcError, errorMessage, toApiRpcError } from '../apiRpc'
import {
  apiTokenListSchema,
  createdApiTokenSchema,
  createdWebhookSchema,
  webhookDeliveryDetailSchema,
  webhookEndpointListSchema,
} from '../apiSchemas'

describe('toApiRpcError', () => {
  it('limite do plano (check_violation + hint): mantém a mensagem e vira isPlanLimit', () => {
    const error = toApiRpcError({
      message: 'Limite de 2 token(s) de API ativo(s) atingido para o plano inicial. Revogue um token ou faça upgrade.',
      code: '23514',
      hint: 'plan_limit_exceeded:api_tokens',
    })
    expect(error.isPlanLimit).toBe(true)
    expect(error.message).toContain('Limite de 2 token(s)')
  })

  it('exceção levantada pela RPC (P0001) mostra a mensagem em português do banco', () => {
    const error = toApiRpcError({ message: 'Endpoint não encontrado', code: 'P0001' })
    expect(error.message).toBe('Endpoint não encontrado')
    expect(error.isPlanLimit).toBe(false)
  })

  it('sem permissão (42501) e rate limit (54000) também mostram a mensagem do banco', () => {
    expect(toApiRpcError({ message: 'Você não tem permissão para gerenciar tokens de API', code: '42501' }).message).toContain('permissão')
    expect(toApiRpcError({ message: 'Muitas tentativas. Aguarde um minuto.', code: '54000' }).message).toContain('Aguarde')
  })

  it('webhook com evento de leads SEM a permissão de exportar (trigger da migration 579) mostra a mensagem em português, não a genérica', () => {
    // Texto exato do RAISE EXCEPTION de enforce_api_webhook_events_export_permission: se o prefixo
    // deixar de casar com OUR_MESSAGE_PREFIX a tela mostraria "Não foi possível concluir a operação".
    const message =
      'Você não tem permissão para assinar eventos de leads, mensagens ou formulários: isso exige a permissão de exportar leads. ' +
      'Use só "campaign.completed" ou peça a permissão ao proprietário da conta.'
    const shown = toApiRpcError({ message, code: '42501' }).message
    expect(shown).toBe(message)
    expect(shown).not.toContain('Não foi possível')
  })

  it('erro técnico (SQL, rede, PostgREST) vira mensagem genérica, sem vazar o detalhe interno', () => {
    const error = toApiRpcError({ message: 'relation "api_tokens" does not exist', code: '42P01' })
    expect(error.message).not.toContain('api_tokens')
    expect(error.message).toContain('Não foi possível')
    expect(toApiRpcError({ message: 'TypeError: Failed to fetch' }).message).not.toContain('TypeError')
  })

  it('mensagem NATIVA do Postgres com o mesmo código (42501/23514) não é exibida crua e não vira "Ver planos"', () => {
    const denied = toApiRpcError({ message: 'permission denied for function create_api_token', code: '42501' })
    expect(denied.message).not.toContain('create_api_token')
    const check = toApiRpcError({ message: 'new row for relation "api_tokens" violates check constraint "x"', code: '23514' })
    expect(check.message).not.toContain('api_tokens')
    expect(check.isPlanLimit).toBe(false)
  })

  it('"Não autenticado" (sessão perdida) pede novo login', () => {
    expect(toApiRpcError({ message: 'Não autenticado', code: '42501' }).message).toContain('sessão expirou')
  })

  it('sessão expirada (JWT / PGRST3xx) pede novo login', () => {
    expect(toApiRpcError({ message: 'JWT expired', code: 'PGRST301' }).message).toContain('sessão expirou')
    expect(toApiRpcError({ message: 'invalid JWT' }).message).toContain('sessão expirou')
  })
})

describe('errorMessage', () => {
  it('usa a mensagem do ApiRpcError e a genérica para qualquer outra coisa', () => {
    expect(errorMessage(new ApiRpcError('Token não encontrado', 'P0001'))).toBe('Token não encontrado')
    expect(errorMessage(new Error('boom interno'))).toContain('Não foi possível')
    expect(errorMessage('texto')).toContain('Não foi possível')
  })
})

describe('schemas das respostas das RPCs', () => {
  const token = {
    id: 'a', name: 'N8N', token_prefix: 'dzp_live_ab12cd34', scopes: ['leads:read'],
    expires_at: null, last_used_at: null, created_at: '2026-10-02T14:03:11.482+00:00',
    created_by: 'u1', created_by_name: 'Ana', revoked_at: null, revoked_by: null, status: 'active',
  }

  it('aceita a linha de list_api_tokens e recusa status desconhecido', () => {
    expect(apiTokenListSchema.safeParse([token]).success).toBe(true)
    expect(apiTokenListSchema.safeParse([{ ...token, status: 'weird' }]).success).toBe(false)
  })

  it('create_api_token exige o segredo `token` na resposta', () => {
    const created = { id: 'a', token: 'dzp_live_x', token_prefix: 'dzp_live_x', name: 'N8N', scopes: ['leads:read'], expires_at: null, organization_id: 'o' }
    expect(createdApiTokenSchema.safeParse(created).success).toBe(true)
    expect(createdApiTokenSchema.safeParse({ ...created, token: undefined }).success).toBe(false)
  })

  it('create_api_webhook_endpoint exige o segredo whsec', () => {
    expect(createdWebhookSchema.safeParse({ id: 'a', name: 'CRM', url: 'https://x.com', events: ['lead.created'], status: 'active', secret: 'whsec_x' }).success).toBe(true)
    expect(createdWebhookSchema.safeParse({ id: 'a', name: 'CRM', url: 'https://x.com', events: ['lead.created'], status: 'active' }).success).toBe(false)
  })

  it('lista de endpoints aceita open_deliveries numérico e status active/paused/disabled', () => {
    const endpoint = {
      id: 'e', name: 'CRM', url: 'https://x.com', events: ['lead.created'], status: 'disabled',
      consecutive_failures: 30, last_success_at: null, last_failure_at: '2026-10-02T14:03:11+00:00',
      disabled_at: '2026-10-02T14:03:11+00:00', disabled_reason: 'Desativado automaticamente',
      created_at: '2026-10-01T10:00:00+00:00', created_by: null, created_by_name: null, open_deliveries: 4,
    }
    expect(webhookEndpointListSchema.safeParse([endpoint]).success).toBe(true)
    expect(webhookEndpointListSchema.safeParse([{ ...endpoint, status: 'banned' }]).success).toBe(false)
  })

  it('detalhe da entrega preserva o payload como veio', () => {
    const detail = {
      id: 'd', endpoint_id: 'e', event_type: 'lead.created', status: 'delivered', attempts: 1, max_attempts: 6,
      next_retry_at: null, last_attempt_at: null, response_code: 200, response_snippet: 'ok', last_error: null,
      created_at: '2026-10-02T14:03:11+00:00', delivered_at: null, payload: { id: 'evt_1', data: { lead: { id: 'x' } } },
    }
    const parsed = webhookDeliveryDetailSchema.parse(detail)
    expect(parsed.payload).toEqual(detail.payload)
  })
})
