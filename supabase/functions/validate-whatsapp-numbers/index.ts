import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { normalizeBrazilianPhone } from '../_shared/phone-normalize.ts'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

const EVO_URL_HOSTNAME = (() => {
  try { return new URL(Deno.env.get('EVOLUTION_API_URL') ?? '').hostname } catch { return '' }
})()

function validateEvoUrl(url: string): string {
  const parsed = new URL(url)
  if (EVO_URL_HOSTNAME && parsed.hostname !== EVO_URL_HOSTNAME) {
    throw new Error(`Host evolution não autorizado: ${parsed.hostname}`)
  }
  return url.replace(/\/$/, '')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Auth ──────────────────────────────────────────────────────────────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const token = authHeader.replace('Bearer ', '')
  const { data: { user }, error: authErr } = await supabase.auth.getUser(token)
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (!profile?.org_id) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Fase 8.6 (ALTO): faltava o gate de assinatura que toda outra function de
  // WhatsApp tem, e não havia rate limit — permitia martelar a Evolution API
  // repetidamente sobre os mesmos leads.
  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  const { data: rateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `validate_wa_numbers:${profile.org_id}`,
    p_max: 10,
    p_window_seconds: 60,
  })
  if (rateOk === false) {
    return new Response(JSON.stringify({ error: 'Limite de 10 validações por minuto atingido. Aguarde e tente novamente.' }), {
      status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Parse body ────────────────────────────────────────────────────────────
  let body: { instance_id?: string; lead_ids?: string[] }
  try { body = await req.json() } catch {
    return new Response(JSON.stringify({ error: 'Body JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { instance_id, lead_ids } = body
  if (!instance_id || !Array.isArray(lead_ids) || lead_ids.length === 0) {
    return new Response(JSON.stringify({ error: 'instance_id e lead_ids[] são obrigatórios' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (lead_ids.length > 100) {
    return new Response(JSON.stringify({ error: 'Máximo 100 leads por chamada' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── IDOR guard: instância pertence à org ──────────────────────────────────
  const { data: inst } = await supabase
    .from('whatsapp_instances')
    .select('instance_name, evolution_url, evolution_key, status')
    .eq('id', instance_id)
    .eq('org_id', profile.org_id)
    .single()
  if (!inst) {
    return new Response(JSON.stringify({ error: 'Instância não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (inst.status !== 'connected') {
    return new Response(JSON.stringify({ error: 'Instância não está conectada' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── IDOR guard: leads pertencem à org ─────────────────────────────────────
  const { data: leads, error: leadsErr } = await supabase
    .from('leads')
    .select('id, phone')
    .in('id', lead_ids)
    .eq('org_id', profile.org_id)
  if (leadsErr) {
    return new Response(JSON.stringify({ error: 'Erro ao buscar leads' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (!leads || leads.length === 0) {
    return new Response(JSON.stringify({ checked: 0, valid: 0, invalid: 0 }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Normalização de telefones ─────────────────────────────────────────────
  const normalizedLeads = leads
    .map(l => ({ id: l.id, phone: normalizeBrazilianPhone(l.phone ?? '') }))
    .filter(l => l.phone !== null) as { id: string; phone: string }[]

  if (normalizedLeads.length === 0) {
    return new Response(JSON.stringify({ checked: 0, valid: 0, invalid: 0 }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Deduplica telefones antes de enviar — a Evolution rejeita duplicatas (HTTP 400)
  const uniquePhones = [...new Set(normalizedLeads.map(l => l.phone))]

  // ── Chamada à Evolution API ───────────────────────────────────────────────
  // Usa || (não ??) para que string vazia também caia no fallback global
  const evoUrl  = validateEvoUrl(inst.evolution_url || EVO_URL)
  const evoKey  = inst.evolution_key  || EVO_KEY
  const instanceName = inst.instance_name

  let evoResult: { exists?: boolean; numberExists?: boolean; number?: string }[] = []
  let validationAvailable = true
  let debugError = ''

  try {
    // Fase 5 da mega-auditoria (MÉDIO): instanceName sem encodeURIComponent —
    // mesmo padrão de path traversal já corrigido nos arquivos irmãos.
    const endpoint = `${evoUrl}/chat/whatsappNumbers/${encodeURIComponent(instanceName)}`
    console.log(`[validate-whatsapp-numbers] POST ${endpoint} unique=${uniquePhones.length} total=${normalizedLeads.length}`)

    const evoRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: evoKey },
      body: JSON.stringify({ numbers: uniquePhones }),
      signal: AbortSignal.timeout(30_000),
    })

    const rawText = await evoRes.text()
    console.log(`[validate-whatsapp-numbers] status=${evoRes.status} body=${rawText.slice(0, 500)}`)

    if (!evoRes.ok) {
      debugError = `HTTP ${evoRes.status}: ${rawText.slice(0, 200)}`
      validationAvailable = false
    } else {
      try {
        const raw = JSON.parse(rawText)
        evoResult = Array.isArray(raw) ? raw : []
        if (!Array.isArray(raw)) {
          console.warn('[validate-whatsapp-numbers] Resposta não é array:', rawText.slice(0, 200))
        }
      } catch {
        console.warn('[validate-whatsapp-numbers] JSON inválido:', rawText.slice(0, 200))
        validationAvailable = false
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logError(supabase, { functionName: 'validate-whatsapp-numbers', error: e, orgId: profile.org_id })
    console.warn('[validate-whatsapp-numbers] Exceção ao chamar Evolution API:', msg)
    debugError = msg
    validationAvailable = false
  }

  // Graceful degradation: endpoint não disponível nesta versão da Evolution API
  if (!validationAvailable) {
    console.error('[validate-whatsapp-numbers] Erro interno:', debugError)
    return new Response(
      JSON.stringify({ checked: 0, valid: 0, invalid: 0, error: 'validation_unavailable' }),
      { headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  // Monta mapa phone → isValid a partir dos resultados da API.
  // A API retorna o campo `number` correspondendo ao número enviado.
  //
  // Fase 8.6 (ALTO): o fallback posicional (`uniquePhones[i]`) combinado com
  // `?? false` na classificação fazia qualquer array filtrado/reordenado
  // pela Evolution virar leads VÁLIDOS marcados como inválidos — o que
  // bloqueia o lead de qualquer campanha por 30 dias, sem reversão na UI.
  // Só usa a posição como fallback quando o array tem o MESMO TAMANHO do
  // enviado (sinal de que não foi filtrado); telefones que não puderem ser
  // determinados com confiança ficam "não resolvidos" nesta rodada — não são
  // marcados como inválidos.
  const positionalFallbackSafe = evoResult.length === uniquePhones.length
  const phoneValidMap = new Map<string, boolean>()
  let unmatchedCount = 0
  for (let i = 0; i < evoResult.length; i++) {
    const item = evoResult[i]
    const isValid = item?.exists === true || item?.numberExists === true
    const phone = item?.number ?? (positionalFallbackSafe ? uniquePhones[i] : undefined)
    if (phone) phoneValidMap.set(phone, isValid)
    else unmatchedCount++
  }
  if (unmatchedCount > 0) {
    console.warn(`[validate-whatsapp-numbers] ${unmatchedCount} resultado(s) sem "number" e sem fallback seguro — não classificados`)
  }

  // ── Atualizar leads (batch por resultado) ────────────────────────────────
  // Agrupa IDs por resultado e faz 2 UPDATEs em vez de N individuais
  const now = new Date().toISOString()
  const validIds: string[]   = []
  const invalidIds: string[] = []
  let unresolvedCount = 0

  for (const lead of normalizedLeads) {
    if (!phoneValidMap.has(lead.phone)) { unresolvedCount++; continue }
    if (phoneValidMap.get(lead.phone)) validIds.push(lead.id); else invalidIds.push(lead.id)
  }

  if (validIds.length > 0) {
    await supabase
      .from('leads')
      .update({ whatsapp_valid: true, whatsapp_validated_at: now })
      .in('id', validIds)
      .eq('org_id', profile.org_id)
  }
  if (invalidIds.length > 0) {
    await supabase
      .from('leads')
      .update({ whatsapp_valid: false, whatsapp_validated_at: now })
      .in('id', invalidIds)
      .eq('org_id', profile.org_id)
  }

  const validCount   = validIds.length
  const invalidCount = invalidIds.length

  console.log(
    `[validate-whatsapp-numbers] org=${profile.org_id} instance=${instanceName} ` +
    `checked=${normalizedLeads.length} valid=${validCount} invalid=${invalidCount} unresolved=${unresolvedCount}`,
  )

  return new Response(
    JSON.stringify({
      checked: normalizedLeads.length,
      valid:   validCount,
      invalid: invalidCount,
      unresolved: unresolvedCount,
    }),
    { headers: { ...CORS, 'Content-Type': 'application/json' } },
  )
})
