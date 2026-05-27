import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const anonKey     = Deno.env.get('SUPABASE_ANON_KEY')!

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Não autorizado')

    // Valida sessão do usuário com chave pública (anon)
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authError } = await userClient.auth.getUser()
    if (authError || !user) throw new Error('Sessão inválida')

    // Executa deleção em cascata via RPC (validação de ownership dentro da função)
    const adminClient = createClient(supabaseUrl, serviceKey)
    const { data, error: rpcErr } = await adminClient.rpc('delete_operator_account', {
      p_user_id: user.id,
    })
    if (rpcErr) throw new Error(rpcErr.message)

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
