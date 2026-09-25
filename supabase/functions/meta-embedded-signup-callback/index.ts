import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'
import { phoneFingerprint } from '../_shared/wa-duplicate-phone.ts'
import { canUseOfficialWhatsApp } from '../_shared/plan-features.ts'
import { registerMetaWebhook } from '../_shared/meta-webhook-register.ts'
import { fetchWabaHealth } from '../_shared/whatsapp/waba-health.ts'
import {
  validateWabaOwnership,
  resolveIsOnBizApp,
  resolveCoexistencePhoneNumberId,
  shouldCallRegister,
  findDuplicateCandidate,
  classifyDuplicateInstance,
  triggerInitialSync,
} from './coexistence.ts'

// Edge Function do Embedded Signup (WhatsApp API Oficial, Fase 1) -- recebe
// o `code` do FB.login() + phone_number_id/waba_id do postMessage
// WA_EMBEDDED_SIGNUP (o frontend, ainda por vir na Task 3, manda os três
// juntos), troca o code por access_token, registra o número na Meta, assina
// o app no webhook da WABA, e grava/atualiza whatsapp_instances com
// provider='meta_official'. Ver docs/superpowers/specs/
// 2026-09-18-whatsapp-api-oficial-fase1-conexao-design.md.
//
// Autenticação idêntica a connect-whatsapp/index.ts -- JWT de usuário comum
// (dono/admin da ORG). NUNCA usar _shared/admin-auth.ts aqui: é exclusivo de
// superadmin de plataforma (is_platform_admin()), gate errado pra uma ação
// de dono de org.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const META_APP_ID = Deno.env.get('META_APP_ID') ?? ''
const META_APP_SECRET = Deno.env.get('META_APP_SECRET') ?? ''
const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`

// Gera um PIN numérico de 6 dígitos exigido pelo endpoint /register da Meta.
// Sem precedente de PIN no projeto -- o mais próximo é
// data-subject-request/index.ts (crypto.getRandomValues, mas token hex de 32
// bytes). Aqui usamos a mesma fonte de aleatoriedade segura, só formatada
// como 6 dígitos.
function generatePin(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  const n = new DataView(bytes.buffer).getUint32(0) % 1_000_000
  return n.toString().padStart(6, '0')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Verify JWT and get user (padrão idêntico a connect-whatsapp/index.ts)
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const jwt = authHeader.replace('Bearer ', '')
  const { data: { user }, error: authErr } = await supabase.auth.getUser(jwt)
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Get org + role/permissões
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

  // Gate: verificar assinatura ativa antes de conectar WhatsApp -- a
  // assinatura ativa vale pra qualquer provedor.
  const subGuard = await requireActiveSubscription(supabase, org.id)
  if (subGuard) return subGuard

  // Bloco E (Task 4): canal oficial reservado a Starter/Pro/Business --
  // isto fechava o "isso é responsabilidade de uma fase futura" citado no
  // comentário antigo acima (removido, já que esta é essa fase). Fase 2
  // Bloco 1 (Task 3, 2026-09-21) liberou o Starter, então hoje só bloqueia
  // o plano Básico. Espelha src/shared/lib/planFeatures.ts::canUseOfficialWhatsApp
  // -- ver _shared/plan-features.ts pra por que é uma cópia e não um import direto.
  if (!canUseOfficialWhatsApp(org.plan)) {
    return new Response(
      JSON.stringify({ error: 'Seu plano não inclui o WhatsApp API Oficial. Faça upgrade para o Starter ou superior.' }),
      { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  // Freio server-side -- mesmo espírito do wa_create/wa_connect de
  // connect-whatsapp (Anti-ban v3, Fase 6.2.1): sem isso, o botão de
  // Embedded Signup clicado em loop gera uma tentativa de /register por
  // clique (que por sua vez já tem rate limit próprio de 10/72h na Meta,
  // mas chegar lá 10 vezes em minutos já é abuso).
  const { data: rateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `wa_meta_connect:${org.id}`,
    p_max: 5,
    p_window_seconds: 600,
  })
  if (!rateOk) {
    return new Response(JSON.stringify({ error: 'Muitas tentativas de conexão — aguarde alguns minutos.' }), {
      status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Parsear o body e trocar code por access_token.
  let body: { code?: string; phone_number_id?: string; waba_id?: string; is_coexistence_signup?: boolean }
  try {
    body = await req.json()
  } catch {
    return new Response(JSON.stringify({ error: 'JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const { code, waba_id, is_coexistence_signup } = body
  // Bloco D (Task 3): o evento FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING do
  // postMessage da Meta garante só waba_id -- ela nunca manda
  // phone_number_id nesse evento específico, diferente do FINISH normal.
  // Por isso phone_number_id vira opcional aqui e é resolvido mais abaixo
  // (GET /{waba_id}/phone_numbers, já com o access_token em mãos) só quando
  // is_coexistence_signup=true; fora desse caso continua obrigatório no
  // body, igual ao comportamento pré-Bloco-D.
  let phone_number_id: string | null = body.phone_number_id ?? null
  if (!code || !waba_id || (!phone_number_id && !is_coexistence_signup)) {
    return new Response(JSON.stringify({ error: 'Dados incompletos do Embedded Signup' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  // IDs da Meta (phone_number_id/waba_id) são sempre numéricos -- validação
  // de formato antes de interpolar em URL. Mesma classe de bug já corrigida
  // em connect-whatsapp/index.ts (Fase 5 da mega-auditoria: instanceName sem
  // encodeURIComponent = path traversal real); aqui reforçamos com
  // whitelist de formato além do encodeURIComponent em cada interpolação.
  // phone_number_id só é validado quando já veio no body (coexistência ainda
  // não tem valor aqui -- será resolvido e validado pela própria Graph API).
  if ((phone_number_id && !/^\d+$/.test(phone_number_id)) || !/^\d+$/.test(waba_id)) {
    return new Response(JSON.stringify({ error: 'Dados incompletos do Embedded Signup' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Troca do code OAuth (uso único, expira em ~30s) pelo access_token do
  // System User -- formato confirmado via busca web (2026-09-18) contra
  // documentação/exemplos reais da Meta: GET .../oauth/access_token com
  // client_id+client_secret+code, resposta { access_token, expires_in }.
  let tokenRes: Response
  try {
    tokenRes = await fetch(
      `${GRAPH_BASE}/oauth/access_token?client_id=${META_APP_ID}&client_secret=${META_APP_SECRET}&code=${encodeURIComponent(code)}`,
      { signal: AbortSignal.timeout(15_000) }
    )
  } catch (e) {
    await logError(supabase, { functionName: 'meta-embedded-signup-callback', error: e, orgId: org.id, context: { step: 'oauth_exchange' } })
    console.error('[meta-embedded-signup-callback] erro de rede ao trocar code por token:', e instanceof Error ? e.message : String(e))
    return new Response(JSON.stringify({ error: 'Não foi possível confirmar a conexão com a Meta, tente novamente.' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!tokenRes.ok) {
    const errBody = await tokenRes.text()
    console.error('[meta-embedded-signup-callback] falha ao trocar code por token:', errBody)
    return new Response(JSON.stringify({ error: 'Não foi possível confirmar a conexão com a Meta, tente novamente.' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const tokenJson = await tokenRes.json() as { access_token?: string; expires_in?: number }
  const accessToken = tokenJson.access_token
  if (!accessToken) {
    return new Response(JSON.stringify({ error: 'Não foi possível confirmar a conexão com a Meta, tente novamente.' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Bloco D: valida que o waba_id recebido do frontend realmente pertence ao
  // token que acabamos de trocar -- sem isso, um cliente mal-intencionado
  // poderia mandar o waba_id de OUTRA empresa no body e a função aceitaria
  // (até aqui só o formato numérico é checado, /^\d+$/, nunca pertencimento).
  // App Access Token no formato "{app-id}|{app-secret}" -- formato padrão da
  // Meta pra chamadas server-a-servidor como debug_token, sem precisar de env
  // var nova (META_APP_ID/META_APP_SECRET já existem desde a Fase 1, ver
  // docs/ENV.md). Lógica em coexistence.ts -- shape de
  // debug_token.data.granular_scopes[] não confirmado contra resposta real
  // da Meta nesta sessão, ver comentário lá.
  const appAccessToken = `${META_APP_ID}|${META_APP_SECRET}`
  const wabaOwnership = await validateWabaOwnership(GRAPH_BASE, accessToken, appAccessToken, waba_id)
  if (!wabaOwnership.ok) {
    console.error(`[meta-embedded-signup-callback] validação debug_token falhou (motivo=${wabaOwnership.reason}) pra waba_id=${waba_id} (Bloco D)`)
    if (wabaOwnership.reason === 'waba_not_granted') {
      return new Response(JSON.stringify({ error: 'waba_id não corresponde ao token autenticado.' }), {
        status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ error: 'Não foi possível validar a conexão com a Meta. Tente novamente.' }), {
      status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Bloco D (Task 3): resolve phone_number_id do lado do backend quando o
  // frontend só mandou waba_id (fluxo de coexistência) -- GET
  // /{waba_id}/phone_numbers já com o access_token validado acima
  // (wabaOwnership confirmou que este token realmente gerencia esta WABA).
  // Lógica pura em coexistence.ts (mesmo motivo de proveniência/teste que as
  // demais funções deste arquivo importadas do mesmo módulo) -- ambiguidade
  // real (WABA com múltiplos números) só gera um aviso no log lá dentro,
  // nunca trava o fluxo (decisão explícita da Task 3: não é motivo pra
  // bloquear a conexão).
  if (!phone_number_id && is_coexistence_signup) {
    const resolution = await resolveCoexistencePhoneNumberId(GRAPH_BASE, waba_id, accessToken)
    if (!resolution.ok) {
      if (resolution.reason === 'fetch_failed' || resolution.reason === 'http_error') {
        return new Response(JSON.stringify({ error: 'Não foi possível identificar o número de telefone desta conta do WhatsApp Business.' }), {
          status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      // 'no_numbers' | 'invalid_id' -- resposta da Meta chegou ok, mas o
      // conteúdo não deu pra usar (WABA sem número, ou shape inesperado).
      return new Response(JSON.stringify({ error: 'Não foi possível identificar o número de telefone desta conta do WhatsApp Business.' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    phone_number_id = resolution.phoneNumberId ?? null
  }
  if (!phone_number_id) {
    // Defensivo: nunca deveria chegar aqui (a validação de body já barra
    // !phone_number_id && !is_coexistence_signup, e o bloco acima resolve ou
    // retorna cedo pro caso de coexistência) -- mas TypeScript não sabe
    // disso estaticamente, e um 400 claro é melhor que um erro de runtime
    // mais abaixo se algum caminho novo escapar dessa garantia no futuro.
    return new Response(JSON.stringify({ error: 'Dados incompletos do Embedded Signup' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Usa o expires_in real devolvido pela Meta em vez de hardcodar 60 dias --
  // mesmo motivo do fix já aplicado em meta-token-refresh (revisão de
  // segurança da Task 2): se a validade real vier menor que 60 dias, o cron
  // de renovação (que só olha `< now() + 10 dias`) pode não pegar a tempo, e
  // o cliente perde a conexão sem aviso. 60 dias é só o fallback documentado
  // se a Meta não mandar expires_in.
  const expiresInMs = typeof tokenJson.expires_in === 'number' && tokenJson.expires_in > 0
    ? tokenJson.expires_in * 1000
    : 60 * 24 * 60 * 60 * 1000

  // Buscar dados de exibição pra mostrar na UI (mesmo se falhar, seguimos --
  // não é crítico pro fluxo de conexão em si).
  let displayJson: { display_phone_number?: string; quality_rating?: string } = {}
  try {
    const displayRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phone_number_id)}?fields=display_phone_number,quality_rating`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (displayRes.ok) {
      displayJson = await displayRes.json() as { display_phone_number?: string; quality_rating?: string }
    }
  } catch (e) {
    await logError(supabase, { functionName: 'meta-embedded-signup-callback', error: e, orgId: org.id, context: { step: 'fetch_display_info' }, severity: 'warning' })
    console.error('[meta-embedded-signup-callback] erro de rede ao buscar dados de exibição (não-crítico):', e instanceof Error ? e.message : String(e))
  }

  // Checar conflito de phone_number_id ANTES de qualquer chamada de escrita
  // na Meta -- índice único parcial da migration 515 garante isso no banco,
  // mas checar aqui devolve um 409 com mensagem clara em vez do erro de
  // constraint cru, e evita registrar/assinar um número que não vamos
  // conseguir salvar mesmo.
  const { data: existing } = await supabase
    .from('whatsapp_instances')
    .select('id, org_id, meta_register_pin, is_on_biz_app, platform_type')
    .eq('phone_number_id', phone_number_id)
    .maybeSingle()

  if (existing && existing.org_id !== org.id) {
    return new Response(JSON.stringify({ error: 'Este número já está conectado a outra conta.' }), {
      status: 409, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const isReconnect = !!existing

  // Bloqueio de instancia duplicada entre provedores: um numero fisico so
  // pode estar ativo num produto WhatsApp por vez (Evolution/WhatsApp Web
  // OU API oficial da Meta, nunca os dois). Checagem GLOBAL (sem filtro de
  // org), mesmo escopo ja usado pra Evolution-vs-Evolution desde 2026-07-30
  // (_shared/wa-duplicate-phone.ts) -- aqui e o caminho simetrico pro lado
  // Meta, que descobre o numero ANTES de qualquer acao irreversivel
  // (/register), entao so rejeita, sem precisar desfazer nada.
  //
  // Diferenca importante em relacao ao check de phone_number_id logo acima:
  // aquele tem backstop real no banco (indice unico parcial da migration 515,
  // tratado via erro 23505 mais abaixo). Este check de fingerprint NAO tem
  // equivalente -- nao existe (nem seria trivial existir) uma constraint
  // unica cruzando phone_number/display_phone_number normalizados por
  // fingerprint. Duas conexoes concorrentes do MESMO numero fisico (Evolution
  // e Meta quase ao mesmo tempo) tem uma janela teorica de alguns segundos
  // (inclui 2 chamadas de rede a Meta -- /register e subscribed_apps -- antes
  // do INSERT/UPDATE final) onde ambas passariam por este SELECT antes de
  // qualquer uma commitar. Risco aceito: exige que o atacante ja controle
  // fisicamente o numero em ambos os provedores (nao e escalonamento de
  // privilegio nem vazamento cross-tenant), pior caso e inconsistencia
  // operacional (2 linhas 'connected' pro mesmo numero), nao comprometimento
  // de dado de outra org.
  if (displayJson.display_phone_number) {
    const targetFp = phoneFingerprint(displayJson.display_phone_number)
    if (targetFp) {
      const { data: candidates } = await supabase
        .from('whatsapp_instances')
        .select('id, org_id, provider, instance_name, phone_number, display_phone_number')
        .eq('status', 'connected')
        .limit(5000)
      // Bloco D: findDuplicateCandidate exclui existing?.id dos candidatos --
      // é isso que faz uma RECONEXÃO do mesmo phone_number_id/org (ex.:
      // renovando onboarding, ou coexistência confirmada depois de uma
      // tentativa anterior) NÃO ser tratada como duplicata: a própria
      // instância já aparece como 'connected' com o mesmo fingerprint, mas
      // não é uma duplicata de verdade. Só bloqueia duplicata real (outro
      // id), com mensagem que distingue Evolution (mesma org, resolvível
      // sozinho em Conexões) de outra organização (classifyDuplicateInstance).
      const dup = findDuplicateCandidate(candidates ?? [], targetFp, existing?.id)
      if (dup) {
        const { message } = classifyDuplicateInstance(dup, displayJson.display_phone_number, org.id)
        return new Response(JSON.stringify({ error: message }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
    }
  }

  // Bloco D: nunca chamar /register num número de coexistência confirmada --
  // isso desconecta o WhatsApp do celular do cliente. Tri-state (coluna
  // whatsapp_instances.is_on_biz_app, migration 523): true=coexistência
  // confirmada (pula), false=Cloud API pura confirmada (registra, igual ao
  // comportamento pré-Bloco-D), null=ainda não sabemos (consulta a Meta uma
  // única vez -- reconexões futuras reusam o valor já persistido em
  // `existing`, sem gastar outra chamada).
  let isOnBizApp: boolean | null = existing?.is_on_biz_app ?? null
  let platformType: string | null = existing?.platform_type ?? null
  if (isOnBizApp === null) {
    const bizAppResult = await resolveIsOnBizApp(GRAPH_BASE, phone_number_id, accessToken)
    isOnBizApp = bizAppResult.isOnBizApp
    platformType = bizAppResult.platformType
  }

  // Registrar o número com PIN gerado -- formato do body confirmado via
  // busca web (2026-09-18) contra a doc real de "Registering phone numbers":
  // POST /{phone-number-id}/register com { messaging_product: "whatsapp",
  // pin: "<6 dígitos>" }.
  //
  // A Meta associa o PIN ao phone_number_id no primeiro /register e nunca
  // devolve esse valor de volta depois -- numa reconexão (isReconnect) é
  // preciso reenviar o MESMO PIN já salvo (migration 517), nunca gerar um
  // novo, ou a chamada tende a falhar sem chance de recuperação. Só gera PIN
  // novo em conexão nova ou reconexão de linha legada sem PIN salvo.
  // Bloco D: `pin` precisa existir no escopo externo pro instanceRow lá
  // embaixo mesmo quando o /register é pulado (isOnBizApp=true) -- nesse
  // caso preserva o PIN já persistido (existing?.meta_register_pin), nunca
  // sobrescrevendo com um valor novo que nunca foi de fato enviado à Meta
  // (evita perder o PIN real de uma conexão que só mudou de Cloud-API-pura
  // pra coexistência depois de já ter sido registrada uma vez).
  let registerRes: Response | null = null
  let pin: string | null = existing?.meta_register_pin ?? null
  if (shouldCallRegister(isOnBizApp)) {
    pin = (isReconnect && existing?.meta_register_pin) ? existing.meta_register_pin : generatePin()
    try {
      registerRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phone_number_id)}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (e) {
      await logError(supabase, { functionName: 'meta-embedded-signup-callback', error: e, orgId: org.id, context: { step: 'register_number' } })
      console.error('[meta-embedded-signup-callback] erro de rede ao registrar número:', e instanceof Error ? e.message : String(e))
      return new Response(JSON.stringify({ error: 'Não foi possível ativar o número na Meta. Tente novamente ou contate o suporte.' }), {
        status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    if (!registerRes.ok) {
      const errBody = await registerRes.text()
      // "já registrado" não é falha real -- número pode já ter sido ativado
      // pelo próprio fluxo do Embedded Signup antes de chegarmos aqui.
      // ATENÇÃO: o includes('already') é uma heurística inicial não
      // confirmada contra a resposta real da Meta (não achamos o texto/código
      // numérico exato de "already registered" numa busca dedicada) -- validar
      // no teste ponta a ponta real (Task 4 do plano) e ajustar se o texto ou
      // error.code numérico divergir.
      if (!errBody.toLowerCase().includes('already')) {
        console.error('[meta-embedded-signup-callback] falha ao registrar número:', errBody)

        // Código 133005 confirmado ao vivo em 2026-09-19: a Meta guarda o PIN
        // de verificação em duas etapas do lado dela, vinculado ao NÚMERO
        // FÍSICO -- se uma tentativa anterior já registrou com sucesso (mesmo
        // que a linha tenha sido perdida depois, ex.: pelo bug do watchdog
        // corrigido nesta mesma sessão), qualquer PIN novo gerado por
        // generatePin() não bate mais e a Meta recusa. Sem isso, o usuário só
        // via "Failed to fetch" no console -- a conexão cai no meio do
        // caminho com uma frequência alta o suficiente pra justificar uma
        // mensagem específica em vez do genérico "tente novamente" (que nunca
        // resolveria sozinho, já que cada tentativa gera outro PIN aleatório
        // diferente, igualmente rejeitado).
        let metaErrorCode: number | undefined
        try {
          metaErrorCode = (JSON.parse(errBody) as { error?: { code?: number } })?.error?.code
        } catch {
          // corpo não-JSON -- segue com metaErrorCode undefined, cai no genérico
        }
        const message = metaErrorCode === 133005
          ? 'A Meta recusou o PIN de verificação deste número'
          : 'Não foi possível ativar o número na Meta'
        const detail = metaErrorCode === 133005
          ? 'Provavelmente já foi registrado antes com outro PIN. Redefina em WhatsApp Manager → esse número → Segurança, ou use outro número.'
          : 'Tente novamente ou contate o suporte.'

        return new Response(JSON.stringify({ error: message, error_detail: detail, meta_error_code: metaErrorCode }), {
          status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
    }
  } else {
    console.log(`[meta-embedded-signup-callback] coexistência confirmada (is_on_biz_app=true) pra phone_number_id=${phone_number_id} -- pulando /register (Bloco D)`)
  }

  // Assinar o app no webhook da WABA -- não-crítico, não aborta o fluxo. Uma
  // falha aqui pode ser corrigida depois (reassinatura manual ou no cron de
  // renovação de token da Fase seguinte); a instância fica salva mesmo assim.
  try {
    const subscribeRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(waba_id)}/subscribed_apps`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!subscribeRes.ok) {
      console.error('[meta-embedded-signup-callback] falha ao assinar webhook da WABA (não-crítico):', await subscribeRes.text())
    }
  } catch (e) {
    await logError(supabase, { functionName: 'meta-embedded-signup-callback', error: e, orgId: org.id, context: { step: 'subscribe_webhook' }, severity: 'warning' })
    console.error('[meta-embedded-signup-callback] erro de rede ao assinar webhook da WABA (não-crítico):', e instanceof Error ? e.message : String(e))
  }

  // WhatsApp API Oficial (Bloco A): registra o callback do webhook POR
  // NÚMERO -- permite multi-tenant no mesmo WABA (cada phone_number_id
  // aponta pra este mesmo endpoint, mas o roteamento por phone_number_id
  // dentro do webhook já resolve a instância certa). Precisa vir DEPOIS
  // de subscribed_apps (armadilha documentada no plano macro: WABA
  // primeiro, número depois) -- por isso está em bloco try/catch PRÓPRIO,
  // separado do de subscribed_apps: uma falha aqui não deve ser confundida
  // com falha na assinatura da WABA, e vice-versa, nos logs.
  // Bloco 7 (Fase 2): lógica extraída pra _shared/meta-webhook-register.ts
  // (registerMetaWebhook) pra ser reusada sem duplicação na reconciliação sob
  // demanda (check-whatsapp-status/index.ts, admin-actions/index.ts). O
  // helper cobre internamente os 3 motivos de falha (token de verificação
  // ausente, resposta não-ok da Graph API, erro de rede) e sempre devolve
  // { success, error }, nunca lança.
  const webhookResult = await registerMetaWebhook(phone_number_id, accessToken)
  if (!webhookResult.success) {
    // Não aborta a conexão por isso -- o número já está funcionalmente
    // conectado pra ENVIO; só o recebimento fica sem funcionar até
    // reprocessar isso manualmente (botão de re-registrar em Conexões, ou
    // reconciliação via admin -- Bloco 7). Preserva o logError que já
    // existia no catch original (visível em /admin/sistema), agora cobrindo
    // também os outros 2 motivos de falha que antes só geravam console.error.
    console.error('[meta-embedded-signup-callback] falha ao registrar override_callback_uri (não-crítico):', webhookResult.error)
    await logError(supabase, {
      functionName: 'meta-embedded-signup-callback',
      error: new Error(webhookResult.error ?? 'falha desconhecida ao registrar override_callback_uri'),
      orgId: org.id,
      context: { step: 'register_webhook_callback' },
      severity: 'warning',
    })
  }

  const instanceRow = {
    org_id: org.id,
    // instance_name gerado a partir do phone_number_id (garante unicidade
    // sem pedir nome ao usuário) -- diferente da Evolution, que exige nome
    // escolhido pelo cliente.
    instance_name: `meta-${phone_number_id}`,
    provider: 'meta_official' as const,
    status: 'connected',
    waba_id,
    phone_number_id,
    display_phone_number: displayJson.display_phone_number ?? null,
    quality_rating: displayJson.quality_rating ?? null,
    // Bloco D: persiste o tri-state resolvido acima -- reconexões futuras
    // reusam este valor (existing?.is_on_biz_app) em vez de reconsultar a
    // Meta, e front-end/Task 7 usam is_on_biz_app pra mostrar o selo de
    // coexistência.
    is_on_biz_app: isOnBizApp,
    platform_type: platformType,
    // meta_access_token dispara o trigger de Vault da migration 515
    // (trg_whatsapp_instance_meta_token_vault_sync) -- só o client
    // service_role (criado no topo desta função) tem permissão de escrever
    // aqui; o padrão do projeto inteiro usa service_role nas Edge Functions
    // após validar o JWT manualmente, nunca o client anon/authenticated.
    meta_access_token: accessToken,
    meta_token_expires_at: new Date(Date.now() + expiresInMs).toISOString(),
    // Persistido pra poder ser reenviado idêntico numa reconexão futura
    // (migration 517) -- ver comentário acima de generatePin()/register.
    meta_register_pin: pin,
    // Bloco 7 (Fase 2): antes desta mudança, webhook_registered nunca virava
    // true pra instância Meta (o único lugar que setava essa coluna era
    // Evolution-only, em check-whatsapp-status/index.ts). Reflete o
    // resultado real do registerMetaWebhook acima.
    webhook_registered: webhookResult.success,
  }

  const { data: saved, error: saveErr } = isReconnect
    ? await supabase.from('whatsapp_instances').update(instanceRow).eq('id', existing!.id).select('id, display_phone_number, quality_rating').single()
    : await supabase.from('whatsapp_instances').insert(instanceRow).select('id, display_phone_number, quality_rating').single()

  // Corrida entre duas requisições concorrentes: ambas passam pela checagem
  // SELECT de conflito (nenhuma via a outra), e uma perde a corrida no
  // INSERT/UPDATE contra o índice único parcial da migration 515 (erro
  // 23505). Nesse ponto o número JÁ foi registrado/assinado na Meta de
  // verdade (efeito irreversível) só que sem persistir -- tratado como o
  // mesmo 409 claro do conflito pré-checado, não como 500 genérico, e
  // logado com destaque pra reconciliação manual.
  if (saveErr?.code === '23505') {
    console.error('[meta-embedded-signup-callback] corrida de phone_number_id -- numero ja registrado na Meta mas linha nao persistiu, precisa reconciliacao manual:', phone_number_id)
    return new Response(JSON.stringify({ error: 'Este número já está conectado a outra conta.' }), {
      status: 409, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (saveErr || !saved) {
    console.error('[meta-embedded-signup-callback] falha ao salvar instância:', saveErr)
    return new Response(JSON.stringify({ error: 'Conexão confirmada na Meta, mas falhou ao salvar no DizPara. Contate o suporte.' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Bloco D (Task 5): dispara os 2 syncs iniciais (contatos + histórico) --
  // UMA VEZ só, logo depois de persistir is_on_biz_app=true. `!isReconnect`
  // garante que isto só roda na PRIMEIRA vez que a coexistência é confirmada
  // pra este número -- uma reconexão (renovar onboarding, token expirado,
  // etc.) nunca redispara, já que cada sync só pode ser pedido uma vez a
  // cada 24h (documentação da Meta) e um redisparo desnecessário
  // desperdiçaria essa janela sem ganho nenhum (os dados já foram
  // sincronizados da primeira vez).
  if (isOnBizApp === true && !isReconnect) {
    await triggerInitialSync(supabase, GRAPH_BASE, saved.id, org.id, phone_number_id, accessToken)
  }

  // Bloco 5 (Fase 3): melhor esforço -- popula billing_status/waba_health já
  // na conexão inicial, sem esperar o primeiro refresh sob demanda ou o cron
  // diário. Nunca bloqueia a conexão: qualquer falha aqui só fica em log.
  try {
    const health = await fetchWabaHealth(phone_number_id, accessToken)
    if (health.ok) {
      await supabase.from('whatsapp_instances').update({
        billing_status: health.billingStatus,
        billing_checked_at: new Date().toISOString(),
        waba_health: health.rawHealth,
      }).eq('id', saved!.id)
    }
  } catch (e) {
    console.error('[meta-embedded-signup-callback] falha ao checar saude da WABA pos-conexao (nao bloqueante):', e instanceof Error ? e.message : String(e))
  }

  return new Response(JSON.stringify(saved), {
    status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
