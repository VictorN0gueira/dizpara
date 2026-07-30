// Edge Function: export-user-data
// LGPD Art. 18, V — portabilidade de dados em autoatendimento.
// Retorna JSON com todos os dados pessoais do usuário autenticado e sua org.
// Formato: application/json com Content-Disposition para download.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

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
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin',
  }
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Método não permitido' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const anonKey     = Deno.env.get('SUPABASE_ANON_KEY')!

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Não autorizado' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Valida sessão com chave pública (anon)
    const jwt = authHeader.replace(/^Bearer\s+/i, '')
    const userClient = createClient(supabaseUrl, anonKey)
    const { data: { user }, error: authError } = await userClient.auth.getUser(jwt)
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Sessão inválida' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Usa service_role apenas para leitura cruzada de tabelas com RLS
    const adminClient = createClient(supabaseUrl, serviceKey)

    // 1. Perfil do usuário
    const { data: profile } = await adminClient
      .from('profiles')
      .select('id, name, role, org_id, created_at, updated_at, niche, avatar_url')
      .eq('id', user.id)
      .maybeSingle()

    if (!profile?.org_id) {
      return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const orgId = profile.org_id
    const isOrgAdmin = ['owner', 'admin'].includes(profile.role)

    // Fase 4.4 da auditoria de veracidade/LGPD (2026-07-30): o dump completo
    // da org (leads, campanhas, equipe) continua restrito a owner/admin —
    // mesmo padrão de create-checkout-session:113-115, sem essa checagem
    // qualquer membro conseguia baixar o dump completo do negócio sem rastro.
    // MAS um `member` também é titular de dados sobre a PRÓPRIA conta (Art.
    // 18 V é individual, não "só quem administra a org") — antes ele não
    // tinha NENHUM jeito de exercer o direito de acesso. Agora recebe um
    // export pessoal reduzido (só o que é sobre ele mesmo).
    if (!isOrgAdmin) {
      const { data: selfRateOk } = await adminClient.rpc('check_rate_limit', {
        p_key: `export-user-data:self:${user.id}`,
        p_max: 5,
        p_window_seconds: 86400,
      })
      if (selfRateOk === false) {
        return new Response(JSON.stringify({ error: 'Limite de exportações atingido. Tente novamente em algumas horas.' }), {
          status: 429,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }

      const exportedAt = new Date().toISOString()
      const selfPayload = {
        exported_at: exportedAt,
        lgpd_notice: 'Exportação gerada conforme LGPD Art. 18, V. Contém apenas os dados da sua própria conta — o dump completo da organização (leads, campanhas, equipe) é restrito a owner/admin.',
        user: {
          id: user.id,
          email: user.email,
          created_at: user.created_at,
          last_sign_in_at: user.last_sign_in_at,
          profile,
        },
      }

      const { error: logSelfErr } = await adminClient.rpc('log_org_event', {
        p_org_id: orgId, p_actor_id: user.id, p_event_type: 'account_data_exported',
        p_entity_name: 'Exportação de dados pessoais (LGPD Art. 18, V) — membro', p_metadata: {},
      })
      if (logSelfErr) console.warn('[export-user-data] log account_data_exported (self) falhou:', logSelfErr.message)

      return new Response(JSON.stringify(selfPayload, null, 2), {
        status: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="dizpara-meus-dados-${exportedAt.slice(0, 10)}.json"`,
        },
      })
    }

    // Limite de exportações — sem isso, uma conta owner/admin comprometida
    // (ou vazada) podia raspar a base inteira da org repetidamente sem
    // nenhum limite. 5 exports/24h é generoso pro uso legítimo (autoatendimento
    // ocasional) e contém o caso patológico. Escopo por org, não por usuário —
    // dois admins da mesma org compartilham a mesma cota.
    const { data: exportRateOk } = await adminClient.rpc('check_rate_limit', {
      p_key: `export-user-data:${orgId}`,
      p_max: 5,
      p_window_seconds: 86400,
    })
    if (exportRateOk === false) {
      return new Response(JSON.stringify({ error: 'Limite de exportações atingido. Tente novamente em algumas horas.' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // 2. Dados da organização (sem campos sensíveis de billing)
    const { data: org } = await adminClient
      .from('organizations')
      .select('id, name, slug, plan, leads_used, leads_limit, created_at')
      .eq('id', orgId)
      .maybeSingle()

    // 3. Leads (campos públicos — sem custom_data_raw para evitar dados de terceiros)
    const { data: leads } = await adminClient
      .from('leads')
      .select('id, name, phone, email, company, status, tags, score, created_at, updated_at, source')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(10000)

    // 4. Campanhas
    const { data: campaigns } = await adminClient
      .from('campaigns')
      .select('id, name, status, channel, created_at, updated_at, sent_count, opened_count, clicked_count')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(1000)

    // 5. Campos personalizados definidos pela org
    const { data: customFields } = await adminClient
      .from('lead_custom_field_definitions')
      .select('id, name, key, field_type, options, created_at')
      .eq('org_id', orgId)
      .order('sort_order')

    // 6. Tags registradas
    const { data: tags } = await adminClient
      .from('tags_registry')
      .select('id, name, color, created_at')
      .eq('org_id', orgId)
      .order('name')

    // 7. Instâncias WhatsApp (sem credenciais/tokens)
    const { data: whatsappInstances } = await adminClient
      .from('whatsapp_instances')
      .select('id, instance_name, phone_number, status, created_at')
      .eq('org_id', orgId)

    // 8. Membros da equipe (sem senhas; apenas perfis públicos da org)
    const { data: teamProfiles } = await adminClient
      .from('profiles')
      .select('id, name, role, created_at')
      .eq('org_id', orgId)

    const exportedAt = new Date().toISOString()

    const payload = {
      exported_at: exportedAt,
      lgpd_notice: 'Exportação gerada conforme LGPD Art. 18, V. Dados referentes à sua conta e organização no DizPara.',
      user: {
        id: user.id,
        email: user.email,
        created_at: user.created_at,
        last_sign_in_at: user.last_sign_in_at,
        profile,
      },
      organization: org,
      team_members: teamProfiles ?? [],
      leads: leads ?? [],
      campaigns: campaigns ?? [],
      custom_field_definitions: customFields ?? [],
      tags: tags ?? [],
      whatsapp_instances: whatsappInstances ?? [],
      totals: {
        leads: (leads ?? []).length,
        campaigns: (campaigns ?? []).length,
        custom_fields: (customFields ?? []).length,
        tags: (tags ?? []).length,
        team_members: (teamProfiles ?? []).length,
      },
    }

    // Rastro de auditoria — export completo da org é o dump mais sensível
    // que o produto oferece (leads, campanhas, equipe inteira). Sem log,
    // não há como saber quem exportou o quê e quando (Fase 0.4 da auditoria).
    // Erros aqui não bloqueiam o download — log_org_event já engole a
    // própria exceção (ver migration 170) e não deve impedir o titular de
    // exercer o direito de portabilidade por uma falha de auditoria.
    const { error: logExportErr } = await adminClient.rpc('log_org_event', {
      p_org_id:      orgId,
      p_actor_id:    user.id,
      p_event_type:  'account_data_exported',
      p_entity_name: 'Exportação de dados da conta (LGPD Art. 18, V)',
      p_metadata:    payload.totals,
    })
    if (logExportErr) console.warn('[export-user-data] log account_data_exported falhou:', logExportErr.message)

    const fileName = `dizpara-meus-dados-${exportedAt.slice(0, 10)}.json`

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`,
      },
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
