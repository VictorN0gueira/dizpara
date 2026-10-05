import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { logError } from '../_shared/log-error.ts'
import { avatarObjectPaths, removeOrgStorageFiles, shouldCancelStripeOnAccountDeletion } from '../_shared/delete-account-policy.ts'

const ALLOWED_ORIGINS = [
  'https://dizpara.com',
  'https://www.dizpara.com',
  'http://localhost:5173',
]

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const anonKey     = Deno.env.get('SUPABASE_ANON_KEY')!

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Não autorizado')

    // Valida sessão do usuário com chave pública (anon). O JWT é forwardado
    // explicitamente no header — `auth.getUser(jwt)` só VALIDA o token, não
    // autentica o client pra chamadas seguintes; sem este header, o client
    // continuaria enviando a anon key como Authorization em .rpc() abaixo,
    // fazendo delete_operator_account rodar como `anon` (sem EXECUTE) em vez
    // de `authenticated` — a RPC nunca teria sucesso por esse caminho.
    const jwt = authHeader.replace(/^Bearer\s+/i, '')
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authError } = await userClient.auth.getUser(jwt)
    if (authError || !user) throw new Error('Sessão inválida')

    // Reautenticação obrigatória — exige senha atual para prevenir deleção
    // por sessão sequestrada. Valida credenciais via /auth/v1/token antes
    // de executar qualquer operação destrutiva.
    const body = await req.json().catch(() => ({}))
    const { password } = body as { password?: string }
    if (!password) throw new Error('Senha obrigatória para confirmar exclusão de conta')

    if (!user.email) throw new Error('Usuário sem e-mail — não é possível reautenticar')

    const adminClient = createClient(supabaseUrl, serviceKey)

    // Rate limit por usuário nas tentativas de senha (Fase A3c, 2026-10-04, revisão de segurança): a chamada ao
    // GoTrue abaixo sai do container sem CF-Connecting-IP, então o rate limit do próprio GoTrue falha aberto e o
    // lockout da migration 169 só existe em auth-login. Com um JWT roubado (vale 1 h) dava para adivinhar a senha
    // sem freio — e acertar destrói a org e cancela a assinatura. FALHA FECHADA (`!== true`): é ação destrutiva,
    // então erro na consulta também recusa.
    const { data: attemptOk } = await adminClient.rpc('check_rate_limit', {
      p_key: `delete-account:${user.id}`,
      p_max: 5,
      p_window_seconds: 900,
    })
    if (attemptOk !== true) {
      return new Response(JSON.stringify({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const reauthRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'apikey': anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: user.email, password }),
    })
    if (!reauthRes.ok) {
      throw new Error('Senha incorreta — não foi possível confirmar a exclusão de conta')
    }

    // Busca perfil antes de qualquer deleção — necessário para email e Stripe cancel
    const { data: profile } = await adminClient
      .from('profiles')
      .select('name, org_id, role')
      .eq('id', user.id)
      .maybeSingle()

    // Quantos owners a org tem — espelha a regra da RPC delete_operator_account (migration 480): a org só é
    // apagada quando quem se exclui é o ÚNICO owner. Lido AQUI, antes do Stripe, para o cancelamento seguir a
    // mesma regra (ver shouldCancelStripeOnAccountDeletion).
    let ownerCount: number | null = null
    if (profile?.org_id && profile.role === 'owner') {
      const { count } = await adminClient
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', profile.org_id)
        .eq('role', 'owner')
      ownerCount = count ?? null
    }

    // Email de confirmação de exclusão — enviado ANTES de deletar, enquanto perfil/email
    // ainda existem. Falha no envio NÃO bloqueia a exclusão.
    if (profile?.org_id && user.email) {
      try {
        await fetch(`${supabaseUrl}/functions/v1/send-transactional-email`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${serviceKey}`,
            'X-Internal-Token': Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? '',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'account_deletion',
            org_id: profile.org_id,
            to_email: user.email,
            user_name: profile.name ?? '',
          }),
        })
      } catch (e) {
        await logError(adminClient, { functionName: 'delete-account', error: e, orgId: profile?.org_id })
        console.error('[delete-account] falha ao enviar email de exclusão (ignorado):', e)
      }
    }

    // Cancela a assinatura Stripe ANTES de deletar os dados.
    // Ao contrário de antes: se o cancelamento falhar (secret ausente, outage),
    // BLOQUEIA a exclusão em vez de prosseguir — senão a org é apagada e a
    // assinatura Stripe segue ativa cobrando um cliente sem registro local
    // (o webhook subscription.deleted não encontra org pra reconciliar).
    //
    // Fase A3c (2026-10-04, revisão de segurança): isto rodava para QUALQUER papel — um member, um admin ou um
    // co-owner cancelava a assinatura paga da organização inteira com a própria senha, pois a RPC lá embaixo só
    // apaga o PRÓPRIO perfil nesses casos. Agora só o owner único (o único caso em que a org é apagada) cancela.
    if (profile?.org_id && shouldCancelStripeOnAccountDeletion({ role: profile.role, ownerCount })) {
      const { data: sub } = await adminClient
        .from('subscriptions')
        .select('stripe_subscription_id, status')
        .eq('org_id', profile.org_id)
        .maybeSingle()

      if (sub?.stripe_subscription_id &&
          !sub.stripe_subscription_id.startsWith('admin_trial_') &&
          !sub.stripe_subscription_id.startsWith('admin_grant_') &&
          sub.status !== 'canceled' && sub.status !== 'canceling') {
        const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')
        if (!stripeKey) {
          console.error('[delete-account] STRIPE_SECRET_KEY ausente — bloqueando exclusão para evitar cobrança órfã')
          throw new Error('Não foi possível cancelar sua assinatura no momento. Tente novamente em instantes ou contate o suporte.')
        }
        try {
          const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })
          await stripe.subscriptions.cancel(sub.stripe_subscription_id)
          console.log(`[delete-account] subscription ${sub.stripe_subscription_id} cancelada no Stripe`)
        } catch (stripeErr) {
          await logError(adminClient, { functionName: 'delete-account', error: stripeErr, orgId: profile?.org_id })
          console.error('[delete-account] falha ao cancelar subscription no Stripe — bloqueando exclusão:', stripeErr)
          throw new Error('Não foi possível cancelar sua assinatura no momento. Tente novamente em instantes ou contate o suporte.')
        }
      }
    }

    // Ultimate Code Review 4.4: quando quem se exclui é o owner único, a RPC
    // abaixo apaga a org inteira (CASCADE em profiles), mas `profiles.id` só
    // tem FK PARA `auth.users` (nunca o contrário) — o CASCADE nunca alcança
    // as contas de autenticação dos colegas. Antes desta função só apagar o
    // `auth.users` do próprio chamador, admins/members da org excluída
    // viravam "logins zumbis": autenticam normalmente, `my_org_id()` retorna
    // null (perfil já não existe), e não têm caminho nenhum de autoexclusão
    // (`delete_operator_account` lançaria "Perfil não encontrado"). O e-mail
    // e demais dados em `auth.users` sobreviviam pra sempre.
    //
    // Captura os colegas ANTES da RPC (o profile deles ainda existe nesse
    // momento) — só usados se a RPC de fato apagar a org.
    const { data: colleagueProfiles } = await adminClient
      .from('profiles')
      .select('id')
      .eq('org_id', profile?.org_id ?? '00000000-0000-0000-0000-000000000000')
      .neq('id', user.id)

    // Executa deleção em cascata via RPC (validação de ownership dentro da função).
    // userClient é necessário aqui: a RPC valida `auth.uid() = p_user_id` internamente;
    // com adminClient (service_role), auth.uid() retorna NULL e a RPC lança "Não autorizado".
    // A RPC tem SECURITY DEFINER, então tem permissões para deletar em cascata mesmo via JWT do usuário.
    const { data, error: rpcErr } = await userClient.rpc('delete_operator_account', {
      p_user_id: user.id,
    })
    if (rpcErr) throw new Error(rpcErr.message)

    // Foto de perfil: `avatars/{id}/avatar` não some sozinha com o usuário do Auth (dado pessoal sobrevivendo à exclusão: 6 dos 7
    // objetos do bucket eram de usuários inexistentes em 2026-10-05). Best-effort — a conta JÁ foi apagada pela RPC; falha só é logada.
    // Fica ANTES dos `deleteUser` abaixo de propósito: se um deles falhar a função lança, o perfil já não existe e não há segunda
    // chance de limpar o arquivo (ficaria órfão). `remove()` devolve `{ error }` em vez de lançar; o try/catch cobre o inesperado.
    try {
      const avatarPaths = avatarObjectPaths([user.id, ...(data?.org_deleted ? (colleagueProfiles ?? []).map(c => c.id) : [])])
      if (avatarPaths.length > 0) {
        const { error: avatarRmErr } = await adminClient.storage.from('avatars').remove(avatarPaths)
        if (avatarRmErr) console.error('[delete-account] falha ao remover avatar(es) do Storage:', avatarRmErr.message)
      }
    } catch (avatarErr) {
      console.error('[delete-account] exceção ao remover avatar(es) do Storage:', avatarErr)
    }

    // Arquivos da ORGANIZAÇÃO (base de conhecimento da IA e mídia de modelos de WhatsApp Oficial): ficavam no Storage para sempre depois de a
    // org ser apagada (a Política de Privacidade admitia isso). Só quando a org de fato sumiu (owner único), mesma razão de ordem do avatar.
    // Best-effort: removeOrgStorageFiles nunca lança; erros só são logados.
    if (data?.org_deleted && profile?.org_id) {
      const orgFiles = await removeOrgStorageFiles(adminClient.storage, profile.org_id)
      if (orgFiles.errors.length > 0) console.error('[delete-account] falha ao limpar arquivos da org no Storage:', orgFiles.errors.join(' | '))
      else console.log(`[delete-account] ${orgFiles.removed} arquivo(s) da org removido(s) do Storage`)
    }

    // Org foi apagada (era o owner único) — limpa auth.users de cada colega
    // que ficaria zumbi. Best-effort: falha aqui não deve impedir a exclusão
    // da própria conta do chamador, já em andamento; erros só são logados.
    if (data?.org_deleted && colleagueProfiles?.length) {
      for (const colleague of colleagueProfiles) {
        const { error: colleagueDelErr } = await adminClient.auth.admin.deleteUser(colleague.id)
        if (colleagueDelErr) {
          console.error(`[delete-account] falha ao remover auth.users do colega ${colleague.id} após exclusão de org:`, colleagueDelErr.message)
        }
      }
    }

    // Remove da auth.users — só service_role pode fazer isso
    const { error: authDelErr } = await adminClient.auth.admin.deleteUser(user.id)
    if (authDelErr) throw new Error(authDelErr.message)

    return new Response(JSON.stringify({ ok: true, org_deleted: data?.org_deleted }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return new Response(JSON.stringify({ error: msg }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
