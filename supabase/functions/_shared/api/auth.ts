// Autenticação do gateway da API pública: chave de borda, token Bearer e
// assinatura ativa. Cada etapa falha FECHADA (na dúvida, nega).

import { ApiError, type SupabaseLike } from './types.ts'

// 'dzp_live_' + 64 hex (256 bits). Formato conferido ANTES de ir ao banco: lixo
// (scanner, token de outro sistema) nem gasta uma chamada de RPC.
const TOKEN_RE = /^dzp_live_[0-9a-f]{64}$/

const UNAUTHORIZED_HEADERS = { 'WWW-Authenticate': 'Bearer realm="dizpara-api"' }

// Mesma mensagem para token malformado / inexistente / revogado / expirado /
// dono sem permissão: quem tenta adivinhar não aprende nada.
const INVALID_TOKEN_MESSAGE = 'Token inválido, expirado ou revogado.'

function unauthorized(message: string): ApiError {
  return new ApiError(401, 'unauthorized', message, { headers: UNAUTHORIZED_HEADERS })
}

/** Comparação em tempo constante (não vaza, pelo tempo de resposta, quantos caracteres acertou). */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const x = enc.encode(a)
  const y = enc.encode(b)
  let diff = x.length ^ y.length
  const len = Math.max(x.length, y.length)
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

/**
 * Toda chamada precisa ter passado pelo Cloudflare, que injeta `x-app-key`
 * (mesmo mecanismo de auth-login/auth-signup): bloqueia quem bate direto no
 * host de origem pulando WAF/rate limit de borda. Sem segredo configurado no
 * ambiente, nega tudo (fail-closed) em vez de abrir.
 */
export function verifyEdgeKey(req: Request, expected: string): void {
  const provided = req.headers.get('x-app-key') ?? ''
  if (!expected || !constantTimeEqual(provided, expected)) {
    throw unauthorized('Não autorizado.')
  }
}

export function extractBearerToken(req: Request): string {
  const header = (req.headers.get('authorization') ?? '').trim()
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  if (!match) {
    throw unauthorized('Envie o token no header Authorization: Bearer <token>.')
  }
  if (!TOKEN_RE.test(match[1])) throw unauthorized(INVALID_TOKEN_MESSAGE)
  return match[1]
}

export interface AuthenticatedToken {
  tokenId: string
  orgId: string
  userId: string
  scopes: ReadonlySet<string>
  plan: string
  /** `can_export_leads` do dono HOJE (migration 579). Fail-closed: ausente = false. */
  canExportLeads: boolean
}

/**
 * Valida o token no banco (validate_api_token, service_role only): hash,
 * revogação, expiração, dono ainda na org e ainda com permissão, escopos
 * recalculados contra as permissões ATUAIS do dono.
 */
export async function authenticateToken(sb: SupabaseLike, token: string): Promise<AuthenticatedToken> {
  const { data, error } = await sb.rpc('validate_api_token', { p_token: token })
  if (error) {
    console.error('[api-v1] validate_api_token falhou:', error.message)
    throw new ApiError(503, 'internal_error', 'Não foi possível validar o token agora. Tente novamente.')
  }
  const result = data as {
    valid?: boolean
    reason?: string
    limit?: number
    token_id?: string
    org_id?: string
    user_id?: string
    kind?: string
    scopes?: string[]
    plan?: string
    can_export_leads?: boolean
  } | null
  // Downgrade de plano: o segredo é de um token real (o hash bateu), só excede o
  // limite de tokens ativos do plano atual -- vale dizer o motivo em vez de um 401
  // genérico (quem chegou até aqui já conhece o segredo; nada novo é revelado).
  // `kind === 'api'` é OBRIGATÓRIO aqui: depois da migration 613, validate_api_token também
  // devolve reason:'plan_token_limit' para uma conexão MCP (kind='mcp') acima do limite de
  // mcp_connections da org -- sem essa checagem, esse branch vazaria o 402 plan_limit_reached
  // (confirmando que o segredo é uma credencial real e rastreada) em vez de cair no 401
  // uniforme que o branch de baixo já garante para qualquer kind !== 'api'.
  if (result?.valid === false && result.kind === 'api' && result.reason === 'plan_token_limit' && typeof result.limit === 'number') {
    throw new ApiError(
      402,
      'plan_limit_reached',
      `Seu plano permite ${result.limit} token(s) de API ativo(s) e este token excede o limite (valem os mais antigos). ` +
        'Revogue tokens que não usa em "API e Integrações" ou faça upgrade do plano.',
      { details: { reason: 'api_tokens_over_plan_limit', limit: result.limit } },
    )
  }
  // kind !== 'api' no MESMO branch que !valid: uma conexão MCP (kind='mcp') tem hash e dono
  // reais, mas não é um token REST -- o gateway nega com a mesma mensagem/caminho de token
  // inválido, nunca revelando que o segredo existe mas é de outro tipo (migration 613).
  //
  // `result.kind ?? 'api'`: um banco SEM a migration 613 aplicada ainda não tem a coluna `kind`,
  // então `validate_api_token` nem devolve essa chave no jsonb pra um token 'api' válido de
  // verdade -- sem o fallback, `result.kind !== 'api'` seria SEMPRE verdadeiro (undefined !==
  // 'api') e 401'aria TODA requisição da API REST, não só as de conexão MCP. Isso tornava o
  // deploy frágil por ORDEM: publicar este auth.ts ANTES da migration 613 aplicar derrubava a
  // API inteira. Uma conexão MCP de verdade SEMPRE tem kind='mcp' explícito (NOT NULL DEFAULT
  // na coluna, migration 613) -- então esse fallback não abre brecha nenhuma pra ela.
  const kind = result?.kind ?? 'api'
  if (!result?.valid || !result.token_id || !result.org_id || !result.user_id || !Array.isArray(result.scopes) || kind !== 'api') {
    throw unauthorized(INVALID_TOKEN_MESSAGE)
  }
  return {
    tokenId: result.token_id,
    orgId: result.org_id,
    userId: result.user_id,
    scopes: new Set(result.scopes),
    plan: result.plan ?? 'basico',
    // Só `true` literal libera: banco antigo (sem a chave) ou valor estranho nega.
    canExportLeads: result.can_export_leads === true,
  }
}

const SUBSCRIPTION_MESSAGES: Record<string, string> = {
  no_subscription: 'Nenhum plano ativo. Assine um plano em Configurações → Planos para usar a API.',
  payment_overdue: 'Pagamento em atraso. Regularize em Configurações → Planos para voltar a usar a API.',
  suspended: 'Conta suspensa. Entre em contato com o suporte.',
  canceled: 'Assinatura cancelada. Reative em Configurações → Planos para usar a API.',
}

/** A API respeita exatamente o mesmo bloqueio de assinatura da UI (check_subscription_active). */
export async function requireActiveSubscription(sb: SupabaseLike, orgId: string): Promise<void> {
  const { data, error } = await sb.rpc('check_subscription_active', { p_org_id: orgId })
  if (error) {
    console.error('[api-v1] check_subscription_active falhou:', error.message)
    throw new ApiError(503, 'internal_error', 'Não foi possível verificar a assinatura agora. Tente novamente.')
  }
  if (data === 'ok') return
  const reason = typeof data === 'string' ? data : 'unknown'
  throw new ApiError(
    403,
    'subscription_inactive',
    SUBSCRIPTION_MESSAGES[reason] ?? 'Assinatura inativa.',
    { details: { reason } },
  )
}
