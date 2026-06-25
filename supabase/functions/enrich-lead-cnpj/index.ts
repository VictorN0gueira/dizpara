import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function normalizeCnpj(cnpj: string): string {
  return cnpj.replace(/\D/g, '')
}

function formatCnpj(cnpj: string): string {
  const d = normalizeCnpj(cnpj)
  return `${d.slice(0,2)}.${d.slice(2,5)}.${d.slice(5,8)}/${d.slice(8,12)}-${d.slice(12,14)}`
}

function isValidCnpj(cnpj: string): boolean {
  if (cnpj.length !== 14) return false
  // Rejeita sequências trivialmente inválidas (00000000000000, 11111111111111, etc.)
  if (/^(\d)\1{13}$/.test(cnpj)) return false

  const calcDigit = (digits: string, len: number): number => {
    let sum = 0
    let pos = len - 7
    for (let i = len; i >= 1; i--) {
      sum += parseInt(digits[len - i]) * pos--
      if (pos < 2) pos = 9
    }
    const rem = sum % 11
    return rem < 2 ? 0 : 11 - rem
  }

  return (
    calcDigit(cnpj, 12) === parseInt(cnpj[12]) &&
    calcDigit(cnpj, 13) === parseInt(cnpj[13])
  )
}

function mapCompanySize(porte: string | undefined): string | null {
  if (!porte) return null
  const map: Record<string, string> = {
    'ME':    'Microempresa (ME)',
    'EPP':   'Pequeno Porte (EPP)',
    'MEDIO': 'Médio Porte',
    'DEMAIS': 'Grande Porte',
  }
  return map[porte] ?? porte
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Método não permitido' }), {
      status: 405, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  try {
    const _authHdr = req.headers.get('Authorization')!
    const _jwt = _authHdr.replace(/^Bearer\s+/i, '')
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: _authHdr } } },
    )

    const { data: { user } } = await supabase.auth.getUser(_jwt)
    if (!user) {
      return new Response(JSON.stringify({ error: 'Não autenticado' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return new Response(JSON.stringify({ error: 'Organização não encontrada' }), {
        status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const guard = await requireActiveSubscription(supabase, profile.org_id)
    if (guard) return guard

    const body = await req.json()
    const { lead_id, cnpj } = body as { lead_id: string; cnpj: string }

    if (!lead_id || !cnpj) {
      return new Response(JSON.stringify({ error: 'lead_id e cnpj são obrigatórios' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const cnpjClean = normalizeCnpj(cnpj)
    if (!isValidCnpj(cnpjClean)) {
      return new Response(JSON.stringify({ error: 'CNPJ inválido — verifique os dígitos' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Verificar que o lead pertence à org do usuário
    const { data: lead } = await supabase
      .from('leads')
      .select('id, org_id')
      .eq('id', lead_id)
      .eq('org_id', profile.org_id)
      .single()

    if (!lead) {
      return new Response(JSON.stringify({ error: 'Lead não encontrado' }), {
        status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Rate limit: máximo 10 consultas de CNPJ por org por minuto
    // check_rate_limit é security definer; requer service_role para executar
    const sbService = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )
    const { data: rateOk } = await sbService.rpc('check_rate_limit', {
      p_key: `enrich_cnpj:${profile.org_id}`,
      p_max: 10,
      p_window_seconds: 60,
    })
    if (rateOk === false) {
      return new Response(JSON.stringify({ error: 'Limite de 10 consultas de CNPJ por minuto atingido.' }), {
        status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Consultar API pública da Receita Federal (via publica.cnpj.ws)
    const cnpjRes = await fetch(`https://publica.cnpj.ws/cnpj/${cnpjClean}`, {
      headers: { 'User-Agent': 'DizPara/1.0 (contato@dizpara.com)' },
      signal: AbortSignal.timeout(10_000),
    })

    if (!cnpjRes.ok) {
      if (cnpjRes.status === 404) {
        return new Response(JSON.stringify({ error: 'CNPJ não encontrado na Receita Federal' }), {
          status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      if (cnpjRes.status === 429) {
        return new Response(JSON.stringify({ error: 'Limite de consultas atingido. Aguarde alguns minutos.' }), {
          status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Erro na API de CNPJ: ${cnpjRes.status}`)
    }

    const cnpjData = await cnpjRes.json()

    const cnaeCode = cnpjData.cnae_fiscal?.toString()
    const cnaeDesc = cnpjData.cnae_fiscal_descricao ?? null

    const updates = {
      cnpj: formatCnpj(cnpjClean),
      company_name: cnpjData.razao_social ?? cnpjData.nome_fantasia ?? null,
      company_size: mapCompanySize(cnpjData.porte),
      company_cnae: cnaeCode && cnaeDesc ? `${cnaeCode} - ${cnaeDesc}` : (cnaeCode ?? null),
      company_state: cnpjData.uf ?? null,
      company_status: cnpjData.descricao_situacao_cadastral ?? null,
    }

    const { error: updateError } = await supabase
      .from('leads')
      .update(updates)
      .eq('id', lead_id)
      .eq('org_id', profile.org_id)

    if (updateError) throw updateError

    return new Response(JSON.stringify({ success: true, data: updates }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('[enrich-lead-cnpj]', err)
    return new Response(JSON.stringify({ error: 'Erro interno ao consultar CNPJ' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
