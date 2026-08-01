import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsApp } from '../_shared/cors.ts'
import { resolvePhotoUrl } from '../_shared/place-photo.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

// Fase 14 da auditoria completa (2026-08-01), achado 14.3 (decisão do
// usuário: foto sob demanda). collect-leads, no modo Radar, grava só
// leads.photo_reference (a referência crua da foto no Google) em vez de já
// baixar/subir pro Storage — essa function faz o download real, chamada só
// no momento em que o cliente ACEITA a oportunidade (radar_accept_opportunity,
// tanto o caminho manual em Radar.tsx quanto o auto-accept via
// radar_accept_opportunity_srv). Idempotente: pula leads que já têm photo_url
// ou que não têm photo_reference — seguro de chamar mais de uma vez pro
// mesmo lote de ids.

const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const MAX_LEAD_IDS_PER_CALL = 200

interface ResolvePhotosRequest {
  lead_ids: string[]
  org_id?: string // só usado (e obrigatório) em chamada interna
}

Deno.serve(async (req) => {
  const cors = corsApp(req)
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405, headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    const contentLength = Number(req.headers.get('content-length') ?? '0')
    if (contentLength > 10_240) {
      return new Response(JSON.stringify({ error: 'Payload muito grande (máx 10KB)' }), {
        status: 413, headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    const internalToken = req.headers.get('X-Internal-Token')
    const expectedInternalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN')
    const isInternalCall = !!expectedInternalToken && internalToken === expectedInternalToken

    const body: ResolvePhotosRequest = await req.json()
    const leadIds = Array.isArray(body.lead_ids) ? body.lead_ids.slice(0, MAX_LEAD_IDS_PER_CALL) : []
    if (leadIds.length === 0) {
      return new Response(JSON.stringify({ resolved: 0 }), { headers: { ...cors, 'Content-Type': 'application/json' } })
    }

    const serviceClient = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)

    let orgId: string
    if (isInternalCall) {
      if (!body.org_id) {
        return new Response(JSON.stringify({ error: 'org_id required for internal call' }), {
          status: 400, headers: { ...cors, 'Content-Type': 'application/json' },
        })
      }
      orgId = body.org_id
    } else {
      const jwt = authHeader.replace(/^Bearer\s+/i, '')
      const { data: { user }, error: authError } = await serviceClient.auth.getUser(jwt)
      if (authError || !user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401, headers: { ...cors, 'Content-Type': 'application/json' },
        })
      }
      const { data: profileRow } = await serviceClient.from('profiles').select('org_id').eq('id', user.id).single()
      if (!profileRow) {
        return new Response(JSON.stringify({ error: 'Profile not found' }), {
          status: 404, headers: { ...cors, 'Content-Type': 'application/json' },
        })
      }
      orgId = profileRow.org_id

      const subError = await requireActiveSubscription(serviceClient, orgId)
      if (subError) return subError
    }

    const mapsKey = Deno.env.get('GOOGLE_MAPS_API_KEY')
    if (!mapsKey) {
      return new Response(JSON.stringify({ error: 'GOOGLE_MAPS_API_KEY não configurada' }), {
        status: 500, headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }
    const publicUrl = Deno.env.get('SUPABASE_PUBLIC_URL') ?? SUPABASE_URL_ENV

    // Defesa em profundidade: sempre filtra por org_id, mesmo em chamada
    // interna — nunca resolve foto de lead de outra org por engano.
    const { data: leads, error: leadsErr } = await serviceClient
      .from('leads')
      .select('id, photo_reference')
      .eq('org_id', orgId)
      .in('id', leadIds)
      .is('photo_url', null)
      .not('photo_reference', 'is', null)

    if (leadsErr) throw leadsErr

    let resolved = 0
    await Promise.allSettled(
      (leads ?? []).map(async (lead: { id: string; photo_reference: string }) => {
        const photoUrl = await resolvePhotoUrl(lead.photo_reference, mapsKey, serviceClient, orgId, publicUrl)
        if (!photoUrl) return
        const { error: updateErr } = await serviceClient
          .from('leads')
          .update({ photo_url: photoUrl })
          .eq('id', lead.id)
        if (!updateErr) resolved++
      }),
    )

    return new Response(JSON.stringify({ resolved }), { headers: { ...cors, 'Content-Type': 'application/json' } })
  } catch (err) {
    console.error('[resolve-lead-photos]', err)
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Erro interno' }), {
      status: 500, headers: { ...corsApp(req), 'Content-Type': 'application/json' },
    })
  }
})
