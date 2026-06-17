// Enriquecimento de email via RDAP do Registro.br.
//
// Dois modos:
//  1. MANUAL (JWT user): body { lead_id | domain } → retorna lista de emails
//     pro frontend escolher. NÃO aplica no banco.
//  2. BATCH AUTO (service_role): body { lead_ids: [...] } → processa em
//     paralelo, aplica auto quando o candidato é unambiguous (rank <= 2,
//     único). Pulado se ambíguo. Chamado pelo collect-leads em background.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { rdapLookup, pickAutoApply } from '../_shared/rdap.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY')!

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

// Timeout individual por chamada RDAP no batch
const PER_LEAD_TIMEOUT_MS = 10_000
// Paralelismo no batch: 10 simultâneos pra não saturar o registro.br
const BATCH_CONCURRENCY = 10

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'Não autenticado' }, 401)

  let body: { lead_id?: string; domain?: string; lead_ids?: unknown }
  try { body = await req.json() } catch { return json({ error: 'JSON inválido' }, 400) }

  // ─── Modo BATCH (server-to-server) ────────────────────────────────────────
  if (Array.isArray(body.lead_ids)) {
    if (token !== SERVICE_KEY) {
      return json({ error: 'Batch mode requer service_role' }, 403)
    }
    if (!body.org_id) {
      return json({ error: 'org_id obrigatório no modo batch' }, 400)
    }
    return await handleBatch(body.lead_ids, String(body.org_id))
  }

  // ─── Modo MANUAL (JWT user) ───────────────────────────────────────────────
  return await handleManual(token, body)
})

// ════════════════════════════════════════════════════════════════════════════
// MODO MANUAL — retorna lista pro frontend escolher
// ════════════════════════════════════════════════════════════════════════════

async function handleManual(jwt: string, body: { lead_id?: string; domain?: string }) {
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  })
  const { data: { user }, error: uErr } = await userClient.auth.getUser()
  if (uErr || !user) return json({ error: 'Sessão inválida' }, 401)

  let domain = ''
  let leadId: string | null = null

  if (body.domain) {
    // Valida que o domínio pertence a pelo menos um lead da org do usuário.
    // Sem isso, qualquer usuário autenticado poderia fazer RDAP lookup de
    // qualquer domínio, usando esta função como proxy de reconhecimento.
    const rawDomain = String(body.domain)

    // Valida formato do domínio antes de usar em ilike para prevenir injection
    const domainRegex = /^[a-zA-Z0-9][a-zA-Z0-9\-\.]{0,252}[a-zA-Z0-9]$/
    if (!domainRegex.test(rawDomain)) {
      return json({ error: 'Domínio inválido' }, 400)
    }

    const { data: matchingLead } = await userClient
      .from('leads')
      .select('id, website')
      .ilike('website', `%${rawDomain}%`)
      .limit(1)
      .maybeSingle()
    if (!matchingLead) {
      return json({ error: 'Domínio não associado a nenhum lead da sua organização' }, 403)
    }
    domain = rawDomain
  } else if (body.lead_id) {
    leadId = String(body.lead_id)
    // RLS garante que o usuário só lê leads da própria org
    const { data: lead, error: lErr } = await userClient
      .from('leads').select('id, website').eq('id', leadId).maybeSingle()
    if (lErr || !lead) return json({ error: 'Lead não encontrado ou sem acesso' }, 404)
    if (!lead.website) return json({ error: 'Lead não tem website cadastrado' }, 400)
    domain = lead.website
  } else {
    return json({ error: 'Informe lead_id ou domain' }, 400)
  }

  const result = await rdapLookup(domain)
  return json({
    supported: result.supported,
    domain: result.domain,
    lead_id: leadId,
    emails: result.emails,
    reason: result.reason,
    notice: 'Dados públicos do Registro.br. Uso comercial sujeito aos termos do NIC.br.',
  })
}

// ════════════════════════════════════════════════════════════════════════════
// MODO BATCH — processa N leads, aplica auto quando unambiguous
// ════════════════════════════════════════════════════════════════════════════

async function handleBatch(rawIds: unknown[], orgId: string) {
  const ids = rawIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
  if (ids.length === 0) return json({ ok: true, processed: 0, applied: 0, skipped: 0 })
  if (ids.length > 200) return json({ error: 'Máximo 200 leads por batch' }, 400)

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // Pega leads candidatos (sem email + com website) — filtro por org_id obrigatório
  // para prevenir acesso cross-tenant de leads de outras organizações
  const { data: leads, error: lErr } = await admin
    .from('leads')
    .select('id, website, email')
    .in('id', ids)
    .eq('org_id', orgId)  // filtro obrigatório: isola leads da org solicitante
  if (lErr) return json({ error: lErr.message }, 500)

  const candidates = (leads ?? []).filter((l: { email: string | null; website: string | null }) =>
    !l.email && !!l.website,
  ) as { id: string; website: string }[]

  let applied = 0
  let skippedAmbiguous = 0
  let skippedNotBr = 0
  let skippedNoOwner = 0
  let errors = 0

  // Processa em lotes paralelos (pool de BATCH_CONCURRENCY)
  for (let i = 0; i < candidates.length; i += BATCH_CONCURRENCY) {
    const slice = candidates.slice(i, i + BATCH_CONCURRENCY)
    const results = await Promise.allSettled(slice.map(async (lead) => {
      const ctrl = new AbortController()
      const tid = setTimeout(() => ctrl.abort(), PER_LEAD_TIMEOUT_MS)
      try {
        const r = await rdapLookup(lead.website, ctrl.signal)
        if (!r.supported) return { lead, kind: 'not_br' as const }
        const pick = pickAutoApply(r.emails)
        if (!pick) {
          if (r.emails.length === 0) return { lead, kind: 'no_owner' as const }
          return { lead, kind: 'ambiguous' as const }
        }
        // Aplica — só se ainda estiver sem email (alguém pode ter editado entre o select e agora)
        const { error: upErr } = await admin
          .from('leads')
          .update({ email: pick.address, email_source: 'rdap' })
          .eq('id', lead.id)
          .is('email', null)
        if (upErr) return { lead, kind: 'error' as const, err: upErr.message }
        return { lead, kind: 'applied' as const, email: pick.address }
      } finally {
        clearTimeout(tid)
      }
    }))

    for (const r of results) {
      if (r.status === 'rejected') { errors++; continue }
      const v = r.value
      switch (v.kind) {
        case 'applied':   applied++; break
        case 'ambiguous': skippedAmbiguous++; break
        case 'not_br':    skippedNotBr++; break
        case 'no_owner':  skippedNoOwner++; break
        case 'error':     errors++; break
      }
    }
  }

  console.log('[enrich-batch]', { total: candidates.length, applied, skippedAmbiguous, skippedNotBr, skippedNoOwner, errors })
  return json({
    ok: true,
    processed: candidates.length,
    applied,
    skipped: skippedAmbiguous + skippedNotBr + skippedNoOwner,
    detail: { skipped_ambiguous: skippedAmbiguous, skipped_not_br: skippedNotBr, skipped_no_owner: skippedNoOwner, errors },
  })
}
