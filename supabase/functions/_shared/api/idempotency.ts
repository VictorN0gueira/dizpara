// Idempotência (header `Idempotency-Key`) do gateway da API pública.
//
// Por quê importa pro bolso do cliente: um timeout de rede num POST que debita
// cota (criar lead, disparar campanha, buscar leads) faz N8N/Make/o próprio
// script REPETIR a chamada. Sem chave de idempotência isso gasta a cota duas
// vezes. Com a chave, a segunda tentativa recebe a MESMA resposta da primeira
// (header `Idempotent-Replay: true`) sem executar nada de novo.
//
// Regras (banco: migration 571):
//   - escopo por organização; chave válida por 24h;
//   - mesma chave + corpo/rota diferente  -> 422 idempotency_key_reused;
//   - mesma chave ainda em andamento       -> 409 idempotency_in_progress;
//   - só resposta 2xx fica guardada: um 402 (cota esgotada) ou 5xx NÃO é
//     repetido pra sempre -- a chave é liberada e o cliente pode retentar.

import { ApiError, type ApiResult, type SupabaseLike } from './types.ts'

const KEY_RE = /^[A-Za-z0-9_\-:.]{1,255}$/

export function parseIdempotencyKey(req: Request): string | null {
  const raw = req.headers.get('idempotency-key')
  if (raw === null) return null
  const key = raw.trim()
  if (!KEY_RE.test(key)) {
    throw new ApiError(
      400,
      'invalid_request',
      'Idempotency-Key inválida: use de 1 a 255 caracteres entre letras, números, "_", "-", ":" e ".".',
    )
  }
  return key
}

/** SHA-256 hex de método + caminho (com query) + corpo bruto. */
export async function hashRequest(method: string, pathAndQuery: string, rawBody: string): Promise<string> {
  const data = new TextEncoder().encode(`${method}\n${pathAndQuery}\n${rawBody}`)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export type IdempotencyBegin =
  | { state: 'new' }
  | { state: 'replay'; result: ApiResult }

export async function beginIdempotency(
  sb: SupabaseLike,
  orgId: string,
  key: string,
  method: string,
  pathAndQuery: string,
  requestHash: string,
): Promise<IdempotencyBegin> {
  const { data, error } = await sb.rpc('api_idempotency_begin', {
    p_org_id: orgId,
    p_key: key,
    p_method: method,
    p_path: pathAndQuery,
    p_request_hash: requestHash,
  })
  if (error || !data) {
    console.error('[api-v1] api_idempotency_begin falhou:', error?.message ?? 'sem retorno')
    throw new ApiError(503, 'internal_error', 'Não foi possível verificar a Idempotency-Key agora. Tente novamente.')
  }
  const res = data as { state: string; status?: number; body?: { data?: unknown; meta?: Record<string, unknown> | null } }
  switch (res.state) {
    case 'new':
      return { state: 'new' }
    case 'replay':
      return {
        state: 'replay',
        result: {
          status: res.status ?? 200,
          data: res.body?.data ?? null,
          meta: res.body?.meta ?? undefined,
          headers: { 'Idempotent-Replay': 'true' },
        },
      }
    case 'mismatch':
      throw new ApiError(
        422,
        'idempotency_key_reused',
        'Esta Idempotency-Key já foi usada em outra requisição (corpo ou rota diferentes). Gere uma chave nova.',
      )
    case 'in_progress':
      throw new ApiError(
        409,
        'idempotency_in_progress',
        'Uma requisição com esta Idempotency-Key ainda está em andamento. Aguarde e tente de novo.',
      )
    default:
      throw new ApiError(503, 'internal_error', 'Resposta inesperada da verificação de Idempotency-Key.')
  }
}

/** Guarda o resultado (só chamar com 2xx). Falha de gravação nunca derruba a resposta já produzida. */
export async function completeIdempotency(
  sb: SupabaseLike,
  orgId: string,
  key: string,
  result: ApiResult,
): Promise<void> {
  const { error } = await sb.rpc('api_idempotency_complete', {
    p_org_id: orgId,
    p_key: key,
    p_status: result.status,
    p_body: { data: result.data ?? null, meta: result.meta ?? null },
  })
  if (error) {
    console.error('[api-v1] api_idempotency_complete falhou:', error.message)
    await releaseIdempotency(sb, orgId, key)
  }
}

/** Libera a chave (resposta não-2xx ou erro): o cliente pode retentar com a MESMA chave. */
export async function releaseIdempotency(sb: SupabaseLike, orgId: string, key: string): Promise<void> {
  const { error } = await sb.rpc('api_idempotency_release', { p_org_id: orgId, p_key: key })
  if (error) console.error('[api-v1] api_idempotency_release falhou:', error.message)
}
