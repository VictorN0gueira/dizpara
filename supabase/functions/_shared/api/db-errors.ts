// Tradução de erro do Postgres/PostgREST pra ApiError SEGURA.
//
// Regra de ouro: só repassa a MENSAGEM quando ela foi escrita de propósito por
// nós (RAISE EXCEPTION das nossas RPCs -- SQLSTATE P0001/42501/54000 -- ou o
// check_violation com HINT de limite de plano dos triggers enforce_*_limit).
// Qualquer outro erro (constraint, FK, sintaxe, timeout...) vira 500 genérico:
// a mensagem crua do banco traz nome de tabela/coluna/constraint e é
// reconhecimento de graça pra quem sonda a API.

import { ApiError } from './types.ts'

export interface PgError {
  code?: string
  message?: string
  hint?: string | null
  details?: string | null
}

export function mapRpcError(error: PgError, fallback = 'Não foi possível concluir a operação.'): ApiError {
  const code = error.code ?? ''
  const message = (error.message ?? '').trim()
  const hint = error.hint ?? ''

  // Trigger de limite de plano (migrations 566/568/e os enforce_* existentes).
  if (code === '23514' && hint.startsWith('plan_limit_exceeded')) {
    return new ApiError(402, 'plan_limit_reached', message || 'Limite do plano atingido.', {
      details: { limit: hint.split(':')[1] ?? null },
    })
  }

  // Exceções levantadas de propósito pelas nossas RPCs.
  if (code === '42501') return new ApiError(403, 'forbidden', message || 'Você não tem permissão para esta ação.')
  if (code === '54000') return new ApiError(429, 'rate_limited', message || 'Muitas tentativas. Aguarde um pouco.')
  if (code === 'P0001' && message) {
    if (/não encontrad[oa]/i.test(message)) return new ApiError(404, 'not_found', message)
    return new ApiError(400, 'invalid_request', message)
  }

  if (code === '23505') return new ApiError(409, 'conflict', 'Já existe um registro com estes dados.')
  if (code === '23503') return new ApiError(422, 'unprocessable', 'Referência inválida: o registro relacionado não existe.')
  if (code === '23514') return new ApiError(400, 'invalid_request', 'Algum valor enviado não é permitido.')
  if (code === '22P02' || code === '22007' || code === '22003') {
    return new ApiError(400, 'invalid_request', 'Algum valor enviado tem formato inválido.')
  }

  console.error('[api-v1] erro de banco não mapeado:', code, message)
  return new ApiError(500, 'internal_error', fallback)
}

/**
 * Desembrulha `{ data, error }` do supabase-js: devolve `data` ou lança a
 * ApiError mapeada. (data e error são mutuamente exclusivos -- CLAUDE.md --,
 * então nunca depende de `data` dentro do ramo de erro.)
 */
export function unwrap<T>(
  res: { data: T | null; error: PgError | null },
  fallback?: string,
): T {
  if (res.error) throw mapRpcError(res.error, fallback)
  return res.data as T
}
