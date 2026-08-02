// Helper de captura de erro real das Edge Functions — complementa (nao
// substitui) o console.error que ja existe em cada catch. Registrado em
// public.platform_error_log (migration 431), visivel no painel
// /admin/sistema do SuperAdmin. Nunca lanca: uma falha ao logar nao pode
// derrubar o fluxo real da function que chamou.

const MAX_MESSAGE_LENGTH = 2000

export interface LogErrorOptions {
  functionName: string
  error: unknown
  context?: Record<string, unknown>
  orgId?: string | null
  severity?: 'error' | 'warning'
}

// deno-lint-ignore no-explicit-any
export async function logError(supabase: any, opts: LogErrorOptions): Promise<void> {
  try {
    const message = opts.error instanceof Error ? opts.error.message : String(opts.error)
    await supabase.from('platform_error_log').insert({
      function_name: opts.functionName,
      error_message: message.slice(0, MAX_MESSAGE_LENGTH),
      error_context: opts.context ?? null,
      org_id: opts.orgId ?? null,
      severity: opts.severity ?? 'error',
    })
  } catch {
    // logging de erro nunca pode virar uma nova fonte de erro
  }
}
