// Classificação de falha das tools (spec, "Tratamento de erro e resiliência"):
// - LÓGICA: rejeição de regra de negócio -- repetir daria o mesmo resultado,
//   então NÃO há retry (só desperdiçaria o teto de tentativas). Vem da nossa
//   própria validação (AiToolLogicalError) ou de exceção Postgres com um
//   ERRCODE de regra de negócio conhecido.
// - TRANSITÓRIA: qualquer outro erro (rede, timeout, conexão) -- retry curto.
export class AiToolLogicalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AiToolLogicalError'
  }
}

export class AiToolDbError extends Error {
  readonly code: string | null
  constructor(message: string, code: string | null) {
    super(message)
    this.name = 'AiToolDbError'
    this.code = code
  }
}

// 22023 invalid_parameter_value, 23514 check_violation (ex.:
// validate_lead_status da migration 547 rejeitando estágio excluído),
// 42501 insufficient_privilege, 23505 unique_violation (achado da review,
// Task 22: repetir a mesma operação sempre dá o mesmo conflito de chave,
// retry nunca resolveria -- nenhum write atual das tools bate em constraint
// UNIQUE, mas a classificação em si estava errada antes desta correção).
const LOGICAL_PG_ERRCODES = new Set(['22023', '23514', '42501', '23505'])

export function throwIfDbError(error: { message?: string; code?: string } | null | undefined): void {
  if (!error) return
  const code = typeof error.code === 'string' && error.code !== '' ? error.code : null
  throw new AiToolDbError(error.message ?? 'erro desconhecido do banco', code)
}

export function isLogicalToolError(err: unknown): boolean {
  if (err instanceof AiToolLogicalError) return true
  if (err instanceof AiToolDbError) return err.code !== null && LOGICAL_PG_ERRCODES.has(err.code)
  return false
}

// 3 retries depois da 1ª tentativa: ≈2,6s no pior caso por tool, cabe
// folgado no tempo da Edge Function.
export const TOOL_RETRY_DELAYS_MS: readonly number[] = [300, 800, 1500]

export interface ToolRetryOptions {
  delaysMs?: readonly number[]
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function runWithToolRetry<T>(op: () => Promise<T>, opts: ToolRetryOptions = {}): Promise<T> {
  const delays = opts.delaysMs ?? TOOL_RETRY_DELAYS_MS
  const sleep = opts.sleep ?? defaultSleep
  for (let attempt = 0; ; attempt++) {
    try {
      return await op()
    } catch (err) {
      if (isLogicalToolError(err) || attempt >= delays.length) throw err
      await sleep(delays[attempt])
    }
  }
}
