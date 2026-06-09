import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const EVOLUTION_API_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const EVOLUTION_WEBHOOK_SECRET = Deno.env.get('EVOLUTION_WEBHOOK_SECRET') ?? ''

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Gate: este endpoint expõe env vars, números de telefone e corpos de mensagens WhatsApp.
  // Em produção retorna 404 para não vazar PII nem facilitar reconhecimento de configuração.
  if (Deno.env.get('ENVIRONMENT') !== 'development') {
    return new Response('Not found', { status: 404 })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // Auth via JWT de usuário
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { data: { user }, error: authErr } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''))
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { data: profile } = await supabase.from('profiles').select('org_id, role').eq('id', user.id).single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem acessar diagnósticos do sistema' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { org_id } = profile

  // ── 1. Variáveis de ambiente críticas ────────────────────────────────────────
  const envStatus = {
    OPENAI_API_KEY: OPENAI_API_KEY
      ? '✅ configurado'
      : '❌ NÃO CONFIGURADO → qualificação IA silenciosamente ignorada',
    INTERNAL_FUNCTION_TOKEN: INTERNAL_FUNCTION_TOKEN
      ? '✅ configurado'
      : '❌ NÃO CONFIGURADO → trigger-processor retorna 401 para TODAS as chamadas',
    EVOLUTION_API_KEY: EVOLUTION_API_KEY
      ? '✅ configurado'
      : '❌ NÃO CONFIGURADO → webhook rejeitado com 503',
    EVOLUTION_WEBHOOK_SECRET: EVOLUTION_WEBHOOK_SECRET
      ? '✅ configurado'
      : `⚠️ ausente (fallback: EVOLUTION_API_KEY = ${EVOLUTION_API_KEY ? '✅' : '❌'})`,
  }

  // ── 2. Estado da org ──────────────────────────────────────────────────────────
  const { data: org } = await supabase
    .from('organizations')
    .select('id, plan, leads_limit, leads_used')
    .eq('id', org_id)
    .single()

  const orgStatus = {
    plan: org?.plan ?? 'desconhecido',
    leads_limit: org?.leads_limit,
    leads_used: org?.leads_used,
    ai_qualify_autorizado: ['inicial', 'pro', 'business'].includes(org?.plan ?? ''),
    diagnostico: !['inicial', 'pro', 'business'].includes(org?.plan ?? '')
      ? `❌ BLOQUEADO: plano '${org?.plan}' não tem acesso à qualificação por IA. Necessário: 'inicial', 'pro' ou 'business'.`
      : '✅ plano autorizado',
  }

  // ── 3. Triggers de AI ─────────────────────────────────────────────────────────
  const { data: triggers } = await supabase
    .from('triggers')
    .select('id, name, enabled, is_system, event_type')
    .eq('org_id', org_id)
    .eq('action_type', 'ai_qualify_lead')

  const triggersStatus = triggers?.length
    ? triggers.map(t => ({
        id: t.id,
        event_type: t.event_type,
        enabled: t.enabled,
        is_system: t.is_system,
        diagnostico: t.is_system
          ? (t.enabled
            ? '✅ system trigger ativo'
            : '⚠️ system trigger desabilitado — mas agora incluído via OR query (is_system fix)')
          : (t.enabled ? '✅ ativo' : '❌ desabilitado e não é system trigger'),
      }))
    : [{ diagnostico: '❌ CRÍTICO: nenhum trigger ai_qualify_lead encontrado para esta org!' }]

  // ── 4. Instâncias WhatsApp ────────────────────────────────────────────────────
  const { data: instances } = await supabase
    .from('whatsapp_instances')
    .select('id, instance_name, status, webhook_registered, phone_number')
    .eq('org_id', org_id)

  const instancesStatus = instances?.map(i => ({
    name: i.instance_name,
    phone_number: i.phone_number,
    status: i.status,
    webhook_registered: i.webhook_registered,
    diagnostico: !i.webhook_registered
      ? '❌ webhook não registrado — mensagens NÃO chegam. Reconecte a instância para registrar.'
      : i.status !== 'connected'
        ? `⚠️ instância desconectada (status: ${i.status}) — webhook pode não funcionar`
        : '✅ ok',
  }))

  // ── 5. Mensagens recentes + bot detection ─────────────────────────────────────
  const { data: recentMsgs } = await supabase
    .from('whatsapp_messages')
    .select('direction, body, sent_at, phone')
    .eq('org_id', org_id)
    .order('sent_at', { ascending: false })
    .limit(10)

  const botDetectionCheck = (() => {
    if (!recentMsgs?.length) return '⚠️ sem mensagens para analisar'
    const latestInbound = recentMsgs.find(m => m.direction === 'inbound')
    const latestOutbound = recentMsgs.find(m => m.direction === 'outbound')
    if (!latestInbound) return '⚠️ sem mensagem inbound recente'
    if (!latestOutbound) return '✅ sem outbound recente — bot detection não será acionado'
    const diffMs = new Date(latestInbound.sent_at).getTime() - new Date(latestOutbound.sent_at).getTime()
    if (diffMs >= 0 && diffMs < 3000) {
      return `❌ BOT DETECTION FALSO POSITIVO: inbound chegou ${diffMs}ms após outbound (threshold: 3000ms). Lead classificado como bot automático. FIX: usar messageTimestamp para inbound.`
    }
    if (diffMs < 0) {
      return `⚠️ Inbound ANTERIOR ao outbound mais recente (diff: ${diffMs}ms) — possível ordem de processamento`
    }
    return `✅ OK: ${diffMs}ms entre inbound e outbound — acima do threshold de bot (3000ms)`
  })()

  // ── 6. Resumo e diagnóstico final ─────────────────────────────────────────────
  const issues: string[] = []
  if (!OPENAI_API_KEY) issues.push('❌ OPENAI_API_KEY ausente → qualificação IA bloqueada silenciosamente')
  if (!INTERNAL_FUNCTION_TOKEN) issues.push('❌ INTERNAL_FUNCTION_TOKEN ausente → trigger-processor rejeita tudo com 401')
  if (!['inicial', 'pro', 'business'].includes(org?.plan ?? '')) {
    issues.push(`❌ Plano '${org?.plan}' bloqueia AI em actionAiQualifyLead — MESMO com trigger encontrado`)
  }
  if (!triggers?.length) issues.push('❌ Nenhum trigger ai_qualify_lead na org')
  const disconnected = instances?.filter(i => i.status !== 'connected') ?? []
  if (disconnected.length) issues.push(`❌ ${disconnected.length} instância(s) desconectada(s)`)
  const unregistered = instances?.filter(i => !i.webhook_registered) ?? []
  if (unregistered.length) issues.push(`❌ ${unregistered.length} instância(s) sem webhook registrado`)
  if (botDetectionCheck.startsWith('❌')) issues.push(botDetectionCheck)

  const report = {
    timestamp: new Date().toISOString(),
    org_id,
    resumo: issues.length === 0
      ? '✅ Configurações OK — verificar Supabase Edge Function logs para diagnóstico detalhado'
      : `🚨 ${issues.length} problema(s) encontrado(s)`,
    problemas_criticos: issues,
    detalhes: {
      env_vars: envStatus,
      org: orgStatus,
      triggers_ai_qualify: triggersStatus,
      instancias_whatsapp: instancesStatus ?? [],
      mensagens_recentes: recentMsgs?.map(m => ({
        direction: m.direction,
        phone: m.phone,
        body: (m.body ?? '').slice(0, 80),
        sent_at: m.sent_at,
      })),
      bot_detection: botDetectionCheck,
    },
  }

  return new Response(JSON.stringify(report, null, 2), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
