// Verificador de pagamento em dia para rotinas de SERVIDOR que iteram várias orgs (cron de sincronização de
// grupos etc.), onde não há JWT de usuário e portanto nem o portão de RLS (migration 592) nem o guard de
// usuário (`requireActiveSubscription`) se aplicam. Fase A3c, 2026-10-04.
//
// Mesma decisão do resto do sistema — `check_subscription_active` devolvendo EXATAMENTE 'ok' — e falha
// fechada: erro na consulta, resposta vazia ou veredito desconhecido contam como "não pago".
//
// Cache por org dentro do verificador: uma org pode ter várias instâncias no mesmo laço, e a consulta é uma
// só. Cada execução do cron cria um verificador novo, então o cache nunca atravessa execuções.

interface RpcClient {
  // deno-lint-ignore no-explicit-any
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message: string } | null }>
}

export function createOrgPaymentChecker(sb: RpcClient): (orgId: string) => Promise<boolean> {
  const cache = new Map<string, boolean>()
  return async function isOrgPaid(orgId: string): Promise<boolean> {
    const cached = cache.get(orgId)
    if (cached !== undefined) return cached
    const { data, error } = await sb.rpc('check_subscription_active', { p_org_id: orgId })
    if (error) console.error('[org-payment-checker] check_subscription_active falhou:', error.message)
    const paid = !error && data === 'ok'
    cache.set(orgId, paid)
    return paid
  }
}
