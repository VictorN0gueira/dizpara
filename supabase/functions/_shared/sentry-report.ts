interface SentryContext {
  orgId?: string
  functionName: string
  extra?: Record<string, unknown>
}

export async function reportToSentry(error: unknown, ctx: SentryContext): Promise<void> {
  const dsn = Deno.env.get('SENTRY_DSN')
  if (!dsn) return

  try {
    const url = new URL(dsn)
    const projectId = url.pathname.replace('/', '')
    const storeUrl = `${url.protocol}//${url.host}/api/${projectId}/store/`
    const publicKey = url.username
    const message = error instanceof Error ? error.message : String(error)
    const stack = error instanceof Error ? error.stack : undefined

    await fetch(storeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: JSON.stringify({
        event_id: crypto.randomUUID().replace(/-/g, ''),
        timestamp: new Date().toISOString(),
        platform: 'javascript',
        level: 'error',
        server_name: 'supabase-edge',
        tags: { org_id: ctx.orgId ?? 'unknown', function: ctx.functionName, runtime: 'deno' },
        extra: ctx.extra,
        exception: {
          values: [{
            type: error instanceof Error ? error.name : 'Error',
            value: message,
            stacktrace: stack ? {
              frames: stack.split('\n').slice(1).map(line => {
                const trimmed = line.trim()
                // Deno stack line: "at functionName (file:///path:row:col)" or "at file:///path:row:col"
                const withParens = trimmed.match(/^at (.+?) \((.+)\)$/)
                const withoutParens = trimmed.match(/^at (.+)$/)
                return {
                  function: withParens?.[1]?.trim() ?? withoutParens?.[1]?.trim() ?? trimmed,
                  filename: withParens?.[2]?.trim() ?? withoutParens?.[1]?.trim() ?? trimmed,
                  in_app: true,
                }
              }),
            } : undefined,
          }],
        },
      }),
    })
  } catch {
    // Nunca quebrar a função por erro do Sentry
  }
}
