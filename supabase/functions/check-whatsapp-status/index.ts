import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { logError } from '../_shared/log-error.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { blockIfDuplicatePhone } from '../_shared/wa-duplicate-phone.ts'
import { registerMetaWebhook } from '../_shared/meta-webhook-register.ts'
import { fetchWabaHealth } from '../_shared/whatsapp/waba-health.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
// Domínio branded pro webhook registrado na Evolution API — evita expor o
// domínio de infraestrutura self-hosted (supabase.vnone.com.br). Separado de
// SUPABASE_URL (que continua server-to-server, usado só pro client interno).
const PUBLIC_API_URL = (Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com').replace(/\/$/, '')

const EVO_URL_HOSTNAME = (() => {
  try { return new URL(Deno.env.get('EVOLUTION_API_URL') ?? '').hostname } catch { return '' }
})()

function validateEvoUrl(url: string): string {
  const parsed = new URL(url)
  if (EVO_URL_HOSTNAME && parsed.hostname !== EVO_URL_HOSTNAME) {
    throw new Error(`Host não autorizado: ${parsed.hostname}`)
  }
  return url.replace(/\/$/, '')
}

// Fase 7.3 da auditoria: usa o webhook_secret da própria instância (coluna
// gerada aleatoriamente, migration 323) em vez de um segredo estático global
// — ver o mesmo comentário em connect-whatsapp/index.ts.
async function registerWebhook(instanceName: string, evoUrl: string, apiKey: string, webhookSecret: string): Promise<boolean> {
  const webhookUrl = `${PUBLIC_API_URL}/functions/v1/whatsapp-webhook?token=${encodeURIComponent(webhookSecret)}`
  try {
    const res = await fetch(`${evoUrl}/webhook/set/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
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
    // Lê body DEPOIS de checar res.ok para não deixar json() falhar mascarar sucesso
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      console.error(`registerWebhook non-ok: ${res.status} — ${errText.slice(0, 200)}`)
      return false
    }
    const json = await res.json().catch(() => null)
    console.log('registerWebhook OK:', JSON.stringify(json))
    return true
  } catch (e) {
    console.error('registerWebhook failed:', e)
    return false
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Validate caller JWT + resolve org_id
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const token = authHeader.replace('Bearer ', '')
  const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  const { data: { user }, error: authErr } = await anonClient.auth.getUser(token)
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { data: profile } = await supabase.from('profiles').select('org_id, role, permissions').eq('id', user.id).single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem verificar conexões WhatsApp' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  // Fase 5 da mega-auditoria (MÉDIO): faltava a mesma checagem granular que
  // os 4 arquivos irmãos (connect-whatsapp, manage-whatsapp-instance,
  // fetch-whatsapp-groups, fetch-whatsapp-group-invite) já fazem — um admin
  // a quem o owner revogou can_access_connections ainda conseguia chamar
  // esta function livremente.
  if (!hasPermission(profile, 'can_access_connections')) {
    return new Response(JSON.stringify({ error: 'Você não tem permissão para gerenciar conexões' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Gate: verificar assinatura ativa
  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  // deno-lint-ignore no-explicit-any
  let body: any
  try {
    body = await req.json()
  } catch {
    return new Response(JSON.stringify({ error: 'JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const instance_id = body.instance_id
  const force_register = body.force_register === true // strict boolean — rejeita "yes", 1, truthy
  const refresh_waba_health = body.refresh_waba_health === true
  if (!instance_id) {
    return new Response(JSON.stringify({ error: 'instance_id required' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: inst } = await supabase.from('whatsapp_instances').select('*')
    .eq('id', instance_id)
    .eq('org_id', profile.org_id)
    .single()
  if (!inst) {
    return new Response(JSON.stringify({ error: 'Instance not found' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Instância meta_official não existe na Evolution -- qualquer chamada
  // connectionState pra ela sempre bate 404 lá, e o caminho de 404 confirmado
  // abaixo (linhas ~159-191) foi escrito pra "instância apagada externamente
  // na Evolution" e APAGA a linha do banco. Sem este guard, toda instância
  // Meta recém-conectada era destruída em minutos por essa mesma checagem
  // (chamada automaticamente pelo reconciliador da tela de Conexões e por
  // este mesmo botão de "registrar webhook") -- achado ao vivo em 2026-09-19.
  //
  // Bloco 7 (Fase 2): force_register=true é o único caso em que a Meta
  // participa deste endpoint de verdade -- é o clique do usuário/superadmin
  // em "registrar webhook" (reactivateWebhook em Connections.tsx, reusado
  // tal como está). Nesse caso, chama a Graph API via o mesmo helper
  // compartilhado usado na conexão inicial (Task 1), em vez do fluxo de
  // connectionState da Evolution, que nunca se aplicaria aqui.
  if (inst.provider === 'meta_official') {
    if ((!force_register && !refresh_waba_health) || !inst.phone_number_id) {
      return new Response(JSON.stringify({
        status: inst.status,
        reason: 'meta_official_not_applicable',
        message: 'Verificação de status via Evolution não se aplica a instâncias da API oficial da Meta.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
    const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
    if (tokenErr || !accessToken) {
      return new Response(JSON.stringify({
        status: inst.status,
        webhook_registered: false,
        reason: 'meta_token_unavailable',
        message: 'Token da Meta indisponível para essa instância.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Saúde/pagamento (Bloco 5, Fase 3) -- roda ANTES do registro de webhook
    // pra que, se o número tiver sido apagado na Meta, a resposta já reflita
    // 'disconnected' sem tentar registrar webhook num número morto.
    let effectiveStatus = inst.status
    if (refresh_waba_health) {
      const health = await fetchWabaHealth(inst.phone_number_id, accessToken)
      if (health.isGone) {
        effectiveStatus = 'disconnected'
        await supabase.from('whatsapp_instances').update({ status: 'disconnected' }).eq('id', instance_id)
      } else if (health.ok) {
        await supabase.from('whatsapp_instances').update({
          billing_status: health.billingStatus,
          billing_checked_at: new Date().toISOString(),
          waba_health: health.rawHealth,
          ...(health.qualityRating ? { quality_rating: health.qualityRating } : {}),
          ...(health.messagingLimitTier ? { messaging_limit_tier: health.messagingLimitTier } : {}),
        }).eq('id', instance_id)
      }
    }

    if (effectiveStatus === 'disconnected') {
      return new Response(JSON.stringify({
        status: 'disconnected',
        reason: 'meta_phone_number_gone',
        message: 'Este número não foi encontrado na Meta -- provavelmente foi removido/desvinculado direto no WhatsApp Manager.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    if (!force_register) {
      return new Response(JSON.stringify({
        status: effectiveStatus,
        reason: 'meta_waba_health_refreshed',
        message: 'Saúde da WABA atualizada.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    const result = await registerMetaWebhook(inst.phone_number_id, accessToken)
    await supabase.from('whatsapp_instances').update({ webhook_registered: result.success }).eq('id', instance_id)
    return new Response(JSON.stringify({
      status: effectiveStatus,
      webhook_registered: result.success,
      reason: result.success ? 'meta_webhook_registered' : 'meta_webhook_registration_failed',
      message: result.success
        ? 'Webhook da Meta registrado com sucesso.'
        : `Não foi possível registrar o webhook da Meta: ${result.error ?? 'erro desconhecido'}`,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  try {
    // Fase 2.3 (CRÍTICO): instance_name é texto livre sem validação de
    // caracteres no servidor — encodeURIComponent fecha o path traversal.
    const res = await fetch(`${EVO_URL}/instance/connectionState/${encodeURIComponent(inst.instance_name)}`, {
      headers: { 'apikey': EVO_KEY },
    })

    if (!res.ok) {
      // 404 = instância apagada externamente na Evolution — remove do banco.
      //
      // Fase 8.3 (ALTO): essa checagem roda sem interação do usuário a cada
      // visita a /connections (reconciliação automática). Um 404 isolado pode
      // ser a Evolution em restart/cold-start (não a instância de fato
      // apagada) — apagar direto destrói whatsapp_groups, wa_instance_events
      // e todo o histórico de saúde/risco em CASCADE por um falso-positivo.
      // Confirma com uma segunda chamada antes de apagar.
      if (res.status === 404) {
        await new Promise((resolve) => setTimeout(resolve, 3000))
        const retryRes = await fetch(`${EVO_URL}/instance/connectionState/${encodeURIComponent(inst.instance_name)}`, {
          headers: { 'apikey': EVO_KEY },
        })
        if (retryRes.status !== 404) {
          console.warn(`[check-whatsapp-status] 404 transiente para ${instance_id} — confirmação respondeu ${retryRes.status}, mantendo status`)
          return new Response(JSON.stringify({
            status: inst.status,
            reason: 'evolution_404_transient',
            message: 'A verificação inicial falhou com 404, mas a confirmação teve sucesso (provável reinício da Evolution). Status mantido.',
          }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
        // Fase 8.3: também não confiar cegamente no delete — se 0 linhas
        // foram afetadas (race, FK, org_id divergente), reportar honestamente
        // em vez de devolver {deleted:true} mentindo pro cliente.
        const { error: delErr, count } = await supabase.from('whatsapp_instances')
          .delete({ count: 'exact' })
          .eq('id', instance_id)
          .eq('org_id', profile.org_id)
        if (delErr || !count) {
          console.error(`[check-whatsapp-status] delete falhou/0 linhas para ${instance_id}:`, delErr?.message)
          return new Response(JSON.stringify({
            status: inst.status,
            reason: 'evolution_404_confirmed',
            message: 'Instância não existe mais no Evolution, mas não foi possível removê-la do banco.',
          }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify({
          deleted: true,
          status: 'deleted',
          message: 'Instância não existe mais no Evolution (confirmado em 2 tentativas). Removida da plataforma.',
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      // 401/403 = falha de autenticação com a Evolution (apikey ausente/incorreta),
      // e 5xx = erro transiente do servidor Evolution — nenhum dos dois indica que
      // a instância de fato caiu. Marcar como 'disconnected' nesses casos gera
      // falso-positivo (ex.: instância real segue conectada no aparelho). Mantém
      // o status atual e reporta que a verificação falhou, em vez de presumir queda.
      if (res.status === 401 || res.status === 403 || res.status >= 500) {
        console.error(`[check-whatsapp-status] Evolution respondeu ${res.status} para instância ${instance_id} — nao e sinal confiavel de desconexao`)
        return new Response(JSON.stringify({
          status: inst.status,
          reason: `evolution_${res.status}`,
          message: `Não foi possível verificar a conexão (Evolution respondeu ${res.status}). Status mantido.`,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      // Demais erros — de fato indicam problema com a instância, marca como desconectada
      await supabase.from('whatsapp_instances').update({
        status: 'disconnected',
        webhook_registered: false,
        qr_code: null,
      }).eq('id', instance_id)
      return new Response(JSON.stringify({
        status: 'disconnected',
        reason: `evolution_${res.status}`,
        message: `Evolution respondeu ${res.status} — marcando como desconectada.`,
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    const json = await res.json()
    const state = json?.instance?.state ?? json?.state ?? 'close'

    let newStatus: 'connected' | 'disconnected' | 'qr_pending' = 'qr_pending'
    let phone_number: string | null = null

    if (state === 'open') {
      newStatus = 'connected'

      // Fetch detailed instance info to get the phone number
      try {
        const detailRes = await fetch(
          `${EVO_URL}/instance/fetchInstances?instanceName=${encodeURIComponent(inst.instance_name)}`,
          { headers: { 'apikey': EVO_KEY } },
        )
        if (detailRes.ok) {
          const detailJson = await detailRes.json()
          // Response is an array; find matching instance
          const instances = Array.isArray(detailJson) ? detailJson : [detailJson]
          const match = instances.find(
            (i: Record<string, unknown>) =>
              (i as { instance?: { instanceName?: string } })?.instance?.instanceName === inst.instance_name
              || (i as { instanceName?: string })?.instanceName === inst.instance_name
          )
          if (match) {
            // Evolution API v2: number is in "owner" like "5581XXXXXX@s.whatsapp.net"
            // or in instance.owner / instance.number / instance.phoneNumber
            const raw: string =
              match?.instance?.owner ??
              match?.instance?.number ??
              match?.instance?.phoneNumber ??
              match?.owner ??
              match?.number ??
              match?.phoneNumber ??
              ''
            // Strip @s.whatsapp.net suffix and any non-digit chars at the end
            phone_number = raw.split('@')[0].replace(/\D/g, '') || null
          }
        }
      } catch {
        // Non-fatal — phone_number stays null
      }

    } else if (state === 'close') {
      newStatus = 'disconnected'
    } else {
      newStatus = 'qr_pending'
    }

    const evoUrl = validateEvoUrl(inst.evolution_url || EVO_URL)
    const apiKey = inst.evolution_key || EVO_KEY

    const updatePayload: Record<string, unknown> = { status: newStatus }
    let webhookRegistered: boolean = inst.webhook_registered ?? false

    if (newStatus === 'connected') {
      // ── Verificar número duplicado (Evolution OU Meta oficial) ────────────
      // Um número físico só pode estar conectado a um produto WhatsApp por
      // vez -- checagem global (nem na mesma org, nem em outra), delegada
      // pra blockIfDuplicatePhone (_shared/wa-duplicate-phone.ts), que
      // compara por fingerprint contra phone_number E display_phone_number.
      if (phone_number) {
        const dup = await blockIfDuplicatePhone(supabase, evoUrl, apiKey, {
          instanceId: instance_id, instanceName: inst.instance_name, orgId: profile.org_id,
          knownPhoneNumber: phone_number,
        })
        if (dup.isDuplicate) {
          return new Response(JSON.stringify({
            status: 'error',
            error: 'duplicate_phone',
            message: `O número +${dup.phoneNumber} já está conectado em outra instância. Desconecte-o primeiro ou use um número diferente.`,
          }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
      }

      // Só registra connected_at na primeira conexão — nunca sobrescreve.
      // Sobrescrever resetaria o relógio de warmup a cada queda de conexão
      // (celular sem sinal, reinício do app), voltando o número ao Dia 1.
      if (!inst.connected_at) updatePayload.connected_at = new Date().toISOString()
      updatePayload.qr_code = null
      if (phone_number) updatePayload.phone_number = phone_number

      // Instância conectada → webhook sempre marcado como ativo no banco.
      // registerWebhook é best-effort: tenta atualizar a config na Evolution,
      // mas não regride o flag mesmo se falhar (webhook pode já estar configurado).
      webhookRegistered = true
      updatePayload.webhook_registered = true
      if (inst.status !== 'connected' || force_register) {
        await registerWebhook(inst.instance_name, evoUrl, apiKey, inst.webhook_secret)
      }
    } else {
      // When disconnecting, clear webhook registration flag
      updatePayload.webhook_registered = false
      webhookRegistered = false
    }

    await supabase.from('whatsapp_instances').update(updatePayload).eq('id', instance_id)

    return new Response(JSON.stringify({ status: newStatus, phone_number, webhook_registered: webhookRegistered }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logError(supabase, { functionName: 'check-whatsapp-status', error: e, orgId: profile?.org_id })
    console.error('[check-whatsapp-status] falha ao verificar status:', msg)
    return new Response(JSON.stringify({ error: 'Erro ao verificar status da conexão', status: 'error' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
