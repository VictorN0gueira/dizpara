// Helper: verifica assinatura ativa antes de qualquer ação de usuário.
// Chame no início de toda edge function que o usuário aciona diretamente.
//
// Uso:
//   const guard = await requireActiveSubscription(supabase, orgId)
//   if (guard) return guard  // retorna 403 imediatamente
//   // ... lógica da função

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

export const SUBSCRIPTION_ERROR_MESSAGES: Record<string, string> = {
  no_subscription: 'Nenhum plano ativo. Acesse Configurações → Planos para assinar.',
  payment_overdue: 'Pagamento em atraso. Acesse Configurações → Planos para regularizar.',
  suspended:       'Conta suspensa. Entre em contato com o suporte.',
  canceled:        'Assinatura cancelada. Acesse Configurações → Planos para reativar.',
}

/**
 * Verifica se o org tem assinatura ativa via RPC SECURITY DEFINER.
 * Retorna null se OK, ou uma Response 403 se bloqueado.
 * A verificação é feita no banco (não confia no JWT payload).
 */
export async function requireActiveSubscription(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
): Promise<Response | null> {
  const { data: result, error } = await supabase.rpc('check_subscription_active', {
    p_org_id: orgId,
  })

  if (error) {
    console.error('[subscription-guard] RPC error:', error.message)
    // Fail-closed: erro na verificação → bloqueia por segurança
    return new Response(
      JSON.stringify({ error: 'Erro ao verificar assinatura. Tente novamente.' }),
      { status: 503, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  if (result === 'ok') return null // assinatura ativa → deixa passar

  const msg = SUBSCRIPTION_ERROR_MESSAGES[result as string] ?? 'Acesso não autorizado.'
  console.warn(`[subscription-guard] bloqueado org=${orgId} reason=${result}`)
  return new Response(
    JSON.stringify({ error: msg, code: result }),
    { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } },
  )
}
