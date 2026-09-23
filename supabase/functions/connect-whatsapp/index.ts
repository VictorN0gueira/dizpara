import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
// Domínio branded pro webhook registrado na Evolution API — evita expor o
// domínio de infraestrutura self-hosted (supabase.vnone.com.br).
const SUPABASE_URL_BASE = (Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com').replace(/\/$/, '')

// Fase 7.3 da auditoria: cada instância tem seu próprio webhook_secret
// (coluna gerada aleatoriamente no banco, migration 323) — antes era um
// único segredo estático pra toda a plataforma, e qualquer chamador que o
// possuísse forjava eventos pra qualquer org só sabendo o instance_name
// (que não é secreto). A query string continua sendo o único canal — a
// Evolution API não suporta headers customizados no webhook que ela dispara.
function buildWebhookUrl(instanceWebhookSecret: string): string {
  return `${SUPABASE_URL_BASE}/functions/v1/whatsapp-webhook?token=${encodeURIComponent(instanceWebhookSecret)}`
}

// Mesmos valores de src/app/providers/OrgContext.tsx WHATSAPP_LIMITS —
// achado real 2026-09-23: ficou em `inicial: 1` depois que a migration 524
// (Fase 2, Bloco 1) subiu o total pra 2 (1 Evolution + 1 Meta oficial
// simultâneas), bloqueando na prática o 2º connect de orgs Starter mesmo com
// o trigger do banco já permitindo -- este pré-check roda ANTES do INSERT.
const WHATSAPP_LIMITS: Record<string, number> = {
  basico: 0,
  inicial: 2,
  pro: 3,
  business: 5,
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Verify JWT and get user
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

  // Get org + plan
  const { data: profile } = await supabase.from('profiles').select('org_id, role, permissions').eq('id', user.id).single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem configurar instâncias WhatsApp' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!hasPermission(profile, 'can_access_connections')) {
    return new Response(JSON.stringify({ error: 'Você não tem permissão para gerenciar conexões' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: org } = await supabase.from('organizations').select('id, plan').eq('id', profile.org_id).single()
  if (!org) {
    return new Response(JSON.stringify({ error: 'Organização não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Gate: verificar assinatura ativa antes de conectar WhatsApp
  const subGuard = await requireActiveSubscription(supabase, org.id)
  if (subGuard) return subGuard

  const limit = WHATSAPP_LIMITS[org.plan] ?? 0

  let body: { instance_name?: string; instance_id?: string }
  try {
    body = await req.json()
  } catch {
    return new Response(JSON.stringify({ error: 'JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { instance_name, instance_id } = body

  let dbInstanceId = instance_id as string | undefined

  if (!dbInstanceId) {
    // New instance — validate name and limits
    if (!instance_name) {
      return new Response(JSON.stringify({ error: 'instance_name obrigatório' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    if (limit === 0) {
      return new Response(JSON.stringify({ error: 'Seu plano não permite instâncias WhatsApp. Faça upgrade.' }), {
        status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Fase 6.2.1 do plano Anti-ban v3: freio server-side pra criação de
    // instância — sem isso, um ciclo create→delete→create é infinito (o
    // limite de plano só conta instâncias vivas). Abrir sessões novas em
    // sequência no mesmo IP é o gatilho mais citado de ban rápido (6.2.2).
    const { data: createRateOk } = await supabase.rpc('check_rate_limit', {
      p_key: `wa_create:${org.id}`,
      p_max: 5,
      p_window_seconds: 600,
    })
    if (!createRateOk) {
      return new Response(JSON.stringify({ error: 'Muitas tentativas de criar instância — aguarde alguns minutos.' }), {
        status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const { count } = await supabase
      .from('whatsapp_instances')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', org.id)

    if ((count ?? 0) >= limit) {
      return new Response(JSON.stringify({
        error: `Limite de ${limit} instância(s) atingido para o plano ${org.plan}. Remova uma existente ou faça upgrade.`,
      }), { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Fase 2.2 (CRÍTICO): instance_name é texto livre sem UNIQUE até a
    // migration 358 — checagem explícita aqui (sem filtro de org) devolve um
    // erro claro em vez do 23514 genérico do banco, e fecha o vetor de
    // sequestro: sem isso, criar uma instância com o MESMO nome de outra org
    // faz o passo seguinte (pré-check na Evolution) encontrar a sessão real
    // da vítima já conectada e reaproveitá-la, redirecionando webhook e
    // envio pra esta org.
    const { data: nameCollision } = await supabase
      .from('whatsapp_instances')
      .select('id')
      .eq('instance_name', instance_name)
      .maybeSingle()
    if (nameCollision) {
      return new Response(JSON.stringify({ error: 'Este nome de instância já está em uso. Escolha outro nome.' }), {
        status: 409, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Create DB record
    const { data: newInst, error: insertErr } = await supabase
      .from('whatsapp_instances')
      .insert({
        org_id: org.id,
        instance_name,
        status: 'disconnected',
        evolution_url: EVO_URL,
        evolution_key: '',
      })
      .select()
      .single()

    if (insertErr) {
      console.error('[connect-whatsapp] falha ao criar instância no banco:', insertErr.message)
      return new Response(JSON.stringify({ error: 'Erro ao criar instância' }), {
        status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    dbInstanceId = (newInst as { id: string }).id
  }

  // Load instance from DB — scope to caller's org to prevent cross-org access
  const { data: inst } = await supabase.from('whatsapp_instances').select('*')
    .eq('id', dbInstanceId!)
    .eq('org_id', org.id)
    .single()
  if (!inst) {
    return new Response(JSON.stringify({ error: 'Instância não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const instanceName = inst.instance_name

  // Fase 6.2.1 do plano Anti-ban v3: freio server-side pra reconexão — hoje
  // o único freio era `isPending` no cliente (contornável). Escopado por
  // instância, não por org: um usuário clicando "gerar novo QR" repetido na
  // MESMA instância é o padrão de abuso, não abrir várias instâncias.
  const { data: connectRateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `wa_connect:${dbInstanceId}`,
    p_max: 10,
    p_window_seconds: 300,
  })
  if (!connectRateOk) {
    return new Response(JSON.stringify({ error: 'Muitas tentativas de conexão — aguarde alguns minutos e tente novamente.' }), {
      status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Pré-check: a instância já existe no Evolution? (caso de "Reconectar"
  // após queda de sessão — a instância continua lá, só desconectada).
  // Evolution retorna 200 com state quando existe, 404 quando não existe.
  let instanceExists = false
  try {
    const stateRes = await fetch(
      `${EVO_URL}/instance/connectionState/${encodeURIComponent(instanceName)}`,
      { headers: { 'apikey': EVO_KEY }, signal: AbortSignal.timeout(10_000) },
    )
    if (stateRes.ok) instanceExists = true
    // Outras respostas (404, 5xx) → tratamos como "não existe", tentamos criar
  } catch {
    // Falha de rede no pré-check — segue o fluxo de tentar criar
  }

  // Cria a instância só se ela ainda não existe no Evolution.
  // Se já existe, pula direto pro /connect pra pegar o QR de novo.
  if (!instanceExists) {
    try {
      const createRes = await fetch(`${EVO_URL}/instance/create`, {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
        body: JSON.stringify({
          instanceName,
          qrcode: true,
          integration: 'WHATSAPP-BAILEYS',
          webhook: {
            url: buildWebhookUrl(inst.webhook_secret),
            enabled: true,
            events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE'],
            byEvents: false,
            base64: true,
          },
        }),
      })

      if (!createRes.ok) {
        const errText = await createRes.text()
        // Tolera: 409 (Conflict) ou 403 com "already in use" / "already exists"
        // (Evolution mudou o status code entre versões — 403 em versões novas).
        const alreadyExists =
          createRes.status === 409 ||
          /already (exists|in use)/i.test(errText) ||
          /name .+? is already/i.test(errText)
        if (!alreadyExists) {
          throw new Error(`Evolution API create error: ${errText}`)
        }
        // Já existia — ok, segue pro connect
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const alreadyExists =
        msg.includes('already exists') ||
        msg.includes('already in use') ||
        msg.includes('409') ||
        /name .+? is already/i.test(msg)
      if (!alreadyExists) {
        await logError(supabase, { functionName: 'connect-whatsapp', error: e, orgId: org?.id })
        console.error('[connect-whatsapp] falha ao criar instância na Evolution:', msg)
        await supabase.from('whatsapp_instances').update({ status: 'error' }).eq('id', dbInstanceId!)
        return new Response(JSON.stringify({ error: 'Erro ao conectar com o WhatsApp. Tente novamente.' }), {
          status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
    }
  }

  // Garante que o webhook está configurado corretamente na Evolution — executa SEMPRE,
  // tanto em instâncias novas quanto existentes (reconexões não recriam a instância,
  // então o webhook ficaria desatualizado sem esta chamada).
  try {
    const webhookUrl = buildWebhookUrl(inst.webhook_secret)
    const webhookSetRes = await fetch(`${EVO_URL}/webhook/set/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
      body: JSON.stringify({
        webhook: {
          url: webhookUrl,
          enabled: true,
          webhookByEvents: false,
          webhookBase64: true,
          events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE'],
        },
      }),
    })
    if (!webhookSetRes.ok) {
      const wErr = await webhookSetRes.text().catch(() => '')
      console.warn(`[connect-whatsapp] webhook/set retornou ${webhookSetRes.status}: ${wErr.slice(0, 200)}`)
    } else {
      console.log(`[connect-whatsapp] webhook/set OK — url=${webhookUrl}`)
    }
  } catch (wErr) {
    // Não falha o fluxo — o QR ainda é útil mesmo se o webhook não atualizou
    console.warn('[connect-whatsapp] falha ao configurar webhook:', wErr instanceof Error ? wErr.message : String(wErr))
  }

  // Get QR code
  try {
    // Fase 5 da mega-auditoria (ALTO): instanceName sem encodeURIComponent,
    // diferente dos outros call sites deste mesmo arquivo — path traversal
    // real (ex: "../connectionState/<instancia-alvo>").
    const connectRes = await fetch(`${EVO_URL}/instance/connect/${encodeURIComponent(instanceName)}`, {
      headers: { 'apikey': EVO_KEY },
      signal: AbortSignal.timeout(15_000),
    })

    if (!connectRes.ok) {
      const errText = await connectRes.text()
      throw new Error(`QR fetch error: ${errText}`)
    }

    const qrJson = await connectRes.json()
    const qrBase64 = qrJson.base64 ?? null
    const qrCode = qrJson.code ?? null

    await supabase.from('whatsapp_instances').update({
      status: 'qr_pending',
      qr_code: qrBase64 ?? qrCode,
    }).eq('id', dbInstanceId!)

    return new Response(JSON.stringify({
      instance_id: dbInstanceId,
      qr_base64: qrBase64,
      qr_code: qrCode,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logError(supabase, { functionName: 'connect-whatsapp', error: e, orgId: org?.id })
    console.error('[connect-whatsapp] falha ao obter QR code:', msg)
    await supabase.from('whatsapp_instances').update({ status: 'error' }).eq('id', dbInstanceId!)
    return new Response(JSON.stringify({ error: 'Erro ao gerar QR code. Tente novamente.' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
