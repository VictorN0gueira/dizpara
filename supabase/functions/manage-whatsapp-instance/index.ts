import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { blockIfDuplicatePhone } from '../_shared/wa-duplicate-phone.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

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

type Action = 'delete' | 'logout' | 'restart' | 'connectionState' | 'rename'

const DISPLAY_NAME_MAX_LENGTH = 60

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Autenticação via JWT de usuário
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)
  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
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
    return new Response(JSON.stringify({ error: 'Apenas administradores podem gerenciar instâncias WhatsApp' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!hasPermission(profile, 'can_access_connections')) {
    return new Response(JSON.stringify({ error: 'Você não tem permissão para gerenciar conexões' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Gate: verificar assinatura ativa
  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  let body: { action: Action; instance_id: string; display_name?: string | null }
  try {
    body = await req.json() as { action: Action; instance_id: string; display_name?: string | null }
  } catch {
    return new Response(JSON.stringify({ error: 'JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { action, instance_id, display_name } = body

  if (!action || !instance_id) {
    return new Response(JSON.stringify({ error: '"action" e "instance_id" são obrigatórios' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const validActions: Action[] = ['delete', 'logout', 'restart', 'connectionState', 'rename']
  if (!validActions.includes(action)) {
    return new Response(JSON.stringify({ error: `Ação inválida: ${action}` }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Buscar instância — verifica que pertence ao org do usuário
  const { data: inst } = await supabase
    .from('whatsapp_instances')
    .select('*')
    .eq('id', instance_id)
    .eq('org_id', profile.org_id)
    .single()

  if (!inst) {
    return new Response(JSON.stringify({ error: 'Instância não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // restart/connectionState chamam a REST API da Evolution direto -- uma
  // instância meta_official nunca existe lá, então bateriam 404 e (em
  // restart) apagariam a linha do banco, achando que "foi removida
  // externamente" (mesmo bug do check-whatsapp-status, achado ao vivo em
  // 2026-09-19). 'delete' fica de fora do guard: já apaga o banco primeiro e
  // trata a chamada à Evolution como best-effort, então é seguro pra
  // qualquer provider. 'logout' saiu do guard em 2026-09-23: agora tem
  // branch dedicado pra meta_official dentro do case abaixo (nunca chama a
  // Evolution) -- era a única forma de "desconectar" uma instância Meta com
  // campanhas vinculadas (delete batia em FK 23503), e uma instância cujo
  // número foi apagado direto no WhatsApp Manager ficava presa em
  // "Conectado" pra sempre sem nenhum caminho de correção pelo usuário.
  if (inst.provider === 'meta_official' && !['delete', 'rename', 'logout'].includes(action)) {
    return new Response(JSON.stringify({
      error: 'Esta ação ainda não está disponível para instâncias da API oficial da Meta.',
    }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  // Fase 2.3 (CRÍTICO): instance_name é texto livre definido pelo próprio
  // usuário na criação (connect-whatsapp), sem validação de caracteres no
  // servidor — só no cliente. Interpolado cru num path de URL, um valor tipo
  // "../instance/logout/<instancia-de-outra-org>" escapa do segmento
  // pretendido quando o `..` é colapsado pela camada HTTP. Mantido SEM
  // encoding aqui na variável (é comparado por igualdade crua contra a
  // resposta da Evolution em wa-duplicate-phone.ts, linha 266 abaixo) —
  // o encodeURIComponent é aplicado individualmente em cada fetch(...) que
  // monta uma URL, não na variável em si.
  const instanceName = inst.instance_name
  let evoUrl: string
  try {
    evoUrl = validateEvoUrl(inst.evolution_url || EVO_URL)
  } catch (e) {
    // Achado 15.5: fora do try/catch principal (que só começa mais abaixo),
    // essa exceção virava 500 em text/plain — e o frontend (Connections.tsx)
    // faz res.json() incondicional, gerando um SyntaxError confuso pro
    // usuário em vez do erro real.
    const msg = e instanceof Error ? e.message : String(e)
    await logError(supabase, { functionName: 'manage-whatsapp-instance', error: e, orgId: profile?.org_id })
    console.error('[manage-whatsapp-instance] evolution_url inválida:', msg)
    return new Response(JSON.stringify({ error: 'Configuração de conexão inválida' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const apiKey = inst.evolution_key || EVO_KEY

  // Fase 6.2.1 do plano Anti-ban v3: freio server-side pra restart/logout —
  // hoje só existia `isPending` no cliente (~40/min, contornável). Ciclos de
  // reconexão em loop são a maior alavanca de infra pra restrição de conta
  // documentada na pesquisa (Fase 6.4 do plano) — 3.500 ciclos em ~3h
  // resultaram em restrição de 72h num caso real. `connectionState`/`delete`
  // ficam de fora: leitura pura e ação terminal, não rotatividade de sessão.
  if (action === 'restart' || action === 'logout') {
    const { data: rateOk } = await supabase.rpc('check_rate_limit', {
      p_key: `wa_${action}:${instance_id}`,
      p_max: 5,
      p_window_seconds: 300,
    })
    if (!rateOk) {
      return new Response(JSON.stringify({ error: `Muitas tentativas de ${action === 'restart' ? 'reiniciar' : 'desconectar'} — aguarde alguns minutos.` }), {
        status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
  }

  try {
    switch (action) {
      // ─── RENAME — apelido puramente visual, nunca toca Evolution/Meta ─────
      case 'rename': {
        // string vazia/null -> volta a mostrar o instance_name técnico.
        const trimmed = typeof display_name === 'string' ? display_name.trim() : null
        if (trimmed && trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
          return new Response(JSON.stringify({ error: `Nome muito longo (máx. ${DISPLAY_NAME_MAX_LENGTH} caracteres).` }), {
            status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
          })
        }
        await supabase.from('whatsapp_instances')
          .update({ display_name: trimmed || null })
          .eq('id', instance_id)
          .eq('org_id', profile.org_id)

        return new Response(JSON.stringify({ ok: true, action: 'rename', display_name: trimmed || null }), {
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

      // ─── DELETE — apaga da Evolution API e do banco ───────────────────────
      case 'delete': {
        // Achado 8.2 (Ultimate Code Review, CRÍTICO): a ordem antiga apagava
        // a sessão na Evolution API PRIMEIRO (irreversível) e só depois
        // tentava apagar do banco — se o DELETE batesse no FK ON DELETE
        // RESTRICT de campaign_recipients/campaign_instance_configs
        // (migration 199), a sessão real já tinha sido destruída, a linha
        // continuava no banco mostrando "Conectado", e toda campanha futura
        // falhava sem nenhuma forma de desfazer.
        //
        // Fix: apaga do banco PRIMEIRO. Só chama a Evolution API depois que
        // o banco confirmar a exclusão — se o FK bloquear, a sessão real
        // nunca é tocada e o usuário recebe um erro acionável.
        const { error: dbErr } = await supabase
          .from('whatsapp_instances')
          .delete()
          .eq('id', instance_id)
          .eq('org_id', profile.org_id)

        if (dbErr) {
          if (dbErr.code === '23503') {
            return new Response(JSON.stringify({
              error: 'Não é possível excluir: esta instância tem campanhas ou histórico vinculados. Desconecte (logout) em vez de excluir, ou remova as campanhas relacionadas primeiro.',
            }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
          }
          throw new Error(dbErr.message)
        }

        // Tenta apagar da Evolution API (não falha se a instância não existir lá)
        await fetch(`${evoUrl}/instance/delete/${encodeURIComponent(instanceName)}`, {
          method: 'DELETE',
          headers: { apikey: apiKey },
        }).catch(e => console.warn('Evolution API delete warning:', e))

        return new Response(JSON.stringify({ ok: true, action: 'delete' }), {
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

      // ─── LOGOUT — desconecta da Evolution API, mantém registro no banco ──
      case 'logout': {
        // meta_official nunca tem sessão na Evolution -- "desconectar" aqui é
        // só marcar o registro local. A Cloud API não tem conceito de
        // "logout de sessão"; o número real muitas vezes já foi apagado ou
        // desvinculado direto no WhatsApp Manager, que é justamente o caso
        // que deixava a instância presa em "Conectado" pra sempre (achado ao
        // vivo em 2026-09-23, ver CLAUDE.md e Bloco 5 da Fase 3 do plano de
        // WhatsApp oficial -- este fix cobre a lacuna imediata; a detecção
        // automática de desconexão fica pra lá).
        if (inst.provider === 'meta_official') {
          await supabase
            .from('whatsapp_instances')
            .update({ status: 'disconnected', webhook_registered: false })
            .eq('id', instance_id)
            .eq('org_id', profile.org_id)

          return new Response(JSON.stringify({ ok: true, action: 'logout' }), {
            headers: { ...CORS, 'Content-Type': 'application/json' },
          })
        }

        const res = await fetch(`${evoUrl}/instance/logout/${encodeURIComponent(instanceName)}`, {
          method: 'DELETE',
          headers: { apikey: apiKey },
        })

        if (!res.ok) {
          // 404 = instância apagada externamente na Evolution → remove do banco
          if (res.status === 404) {
            const { error: delErr } = await supabase
              .from('whatsapp_instances')
              .delete()
              .eq('id', instance_id)
              .eq('org_id', profile.org_id)
            // Achado ao vivo em 2026-09-23 (mesma revisão do fix de cima):
            // esse DELETE nunca conferia o erro -- se a instância tivesse
            // campanhas/histórico vinculados (FK 23503), o erro era engolido
            // e a resposta dizia "deleted:true" mesmo sem apagar nada.
            if (delErr) {
              if (delErr.code === '23503') {
                return new Response(JSON.stringify({
                  error: 'Instância removida da Evolution, mas não é possível apagar o registro local: há campanhas ou histórico vinculados.',
                }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
              }
              throw new Error(delErr.message)
            }
            return new Response(JSON.stringify({ ok: true, action: 'logout', deleted: true }), {
              headers: { ...CORS, 'Content-Type': 'application/json' },
            })
          }
          const errText = await res.text()
          throw new Error(`Evolution API logout error: ${errText}`)
        }

        await supabase
          .from('whatsapp_instances')
          .update({
            status: 'disconnected',
            qr_code: null,
            phone_number: null,
            webhook_registered: false,
          })
          .eq('id', instance_id)

        return new Response(JSON.stringify({ ok: true, action: 'logout' }), {
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

      // ─── RESTART — reinicia a instância na Evolution API ─────────────────
      case 'restart': {
        const res = await fetch(`${evoUrl}/instance/restart/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { apikey: apiKey },
        })

        // 404 = instância não existe mais na Evolution (apagada externamente).
        // Remove o registro do banco para sincronizar o estado.
        if (res.status === 404) {
          await supabase
            .from('whatsapp_instances')
            .delete()
            .eq('id', instance_id)
            .eq('org_id', profile.org_id)
          return new Response(JSON.stringify({
            ok: true,
            action: 'restart',
            deleted: true,
            message: 'Instância não encontrada na Evolution API — registro removido da plataforma.',
          }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
        }

        if (!res.ok) {
          const errText = await res.text()
          throw new Error(`Evolution API restart error: ${errText}`)
        }

        // Aguarda instância estabilizar após restart
        await new Promise(r => setTimeout(r, 1500))

        return new Response(JSON.stringify({ ok: true, action: 'restart' }), {
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

      // ─── CONNECTION STATE — consulta estado atual na Evolution API ────────
      case 'connectionState': {
        const res = await fetch(`${evoUrl}/instance/connectionState/${encodeURIComponent(instanceName)}`, {
          headers: { apikey: apiKey },
        })

        if (!res.ok && res.status !== 404) {
          const errText = await res.text()
          throw new Error(`Evolution API connectionState error: ${errText}`)
        }

        let evoState = 'close'
        if (res.ok) {
          const json = await res.json() as { instance?: { state?: string } }
          evoState = json?.instance?.state ?? 'close'
        }

        const statusMap: Record<string, string> = {
          open: 'connected',
          close: 'disconnected',
          closed: 'disconnected',
          connecting: 'qr_pending',
        }
        const newStatus = statusMap[evoState.toLowerCase()] ?? 'disconnected'

        // Sincronizar status no banco se divergir
        if (inst.status !== newStatus) {
          // Achado real (pedido do usuário, 2026-07-31): um número não pode
          // ficar 'connected' em duas instâncias ao mesmo tempo — nem na
          // mesma org, nem em orgs diferentes. Esta ação também marcava
          // 'connected' sem checar nada — ver _shared/wa-duplicate-phone.ts.
          if (newStatus === 'connected') {
            const dup = await blockIfDuplicatePhone(supabase, evoUrl, apiKey, {
              instanceId: instance_id, instanceName, orgId: profile.org_id,
            })
            if (dup.isDuplicate) {
              return new Response(JSON.stringify({
                ok: false, action: 'connectionState', error: 'duplicate_phone',
                message: `O número +${dup.phoneNumber} já está conectado em outra instância. Desconecte-o primeiro ou use um número diferente.`,
              }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
            }
          }
          const update: Record<string, unknown> = { status: newStatus }
          if (newStatus === 'disconnected') {
            update.qr_code = null
            update.phone_number = null
            update.webhook_registered = false
          }
          await supabase.from('whatsapp_instances').update(update).eq('id', instance_id)
        }

        return new Response(JSON.stringify({
          ok: true,
          action: 'connectionState',
          evo_state: evoState,
          status: newStatus,
        }), {
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
    }
  } catch (err) {
    await logError(supabase, { functionName: 'manage-whatsapp-instance', error: err, orgId: profile?.org_id })
    console.error(`manage-whatsapp-instance [${action}] error:`, err)
    return new Response(JSON.stringify({ error: 'Erro ao gerenciar instância WhatsApp' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
