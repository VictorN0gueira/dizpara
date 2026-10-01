// Tratamento do evento account_update/phone_number_quality_update da Meta
// Cloud API. Extraído de index.ts (Bloco E, Task 2) pro mesmo motivo de
// extract-meta.ts: index.ts chama `Deno.serve(...)` no escopo do módulo, e
// importar esse arquivo num teste exige `--allow-net` (Deno.serve tenta
// abrir a porta assim que o módulo é importado) -- permissão que o comando
// de teste padrão deste projeto não concede. Mantendo a lógica testável
// separada, `deno test --allow-env --allow-read` (sem --allow-net) continua
// funcionando, igual ao padrão já usado por extract-meta.ts/extract-meta.test.ts.

// ATENÇÃO: shape de account_update pra quality_rating/messaging_limit_tier
// NÃO está confirmado contra um evento real da Meta neste projeto (ver
// "Antes de começar" item 4 do plano do Bloco A) -- parsing deliberadamente
// tolerante (optional chaining em todo campo), nunca lança se o formato não
// bater com o esperado. Confirmar contra o payload real no teste ao vivo
// (Task 14) e ajustar os nomes de campo se necessário.
//
// RESOLUÇÃO DE INSTÂNCIA (achado real da revisão de segurança da Task 11):
// este evento é reportado por WABA (entry.id), NÃO por número -- value NÃO
// tem metadata.phone_number_id (só messages/statuses têm). Antes desta
// correção, o laço principal descartava o evento inteiro antes mesmo de
// chamar este handler, tornando a Task 11 inteira código morto em
// produção. Estratégia de resolução, do mais confiável pro mais frágil:
//   1. value.metadata?.phone_number_id, caso a Meta realmente mande (não
//      confirmado, mas grátis de tentar primeiro).
//   2. Correspondência unívoca por waba_id -- só aplica quando exatamente 1
//      instância meta_official está conectada àquela WABA (caso comum: 1
//      número por WABA). Múltiplas instâncias na mesma WABA sem um campo
//      de número no payload = ambíguo, nunca adivinha, só loga.
import { logError } from '../_shared/log-error.ts'

// deno-lint-ignore no-explicit-any
export async function handleAccountUpdate(supabase: any, wabaId: string, value: Record<string, unknown>): Promise<void> {
  const qualityRating = (value as { current_limit?: string; quality_rating?: string }).quality_rating ?? null
  const messagingLimitTier = (value as { current_limit?: string }).current_limit ?? null
  if (!qualityRating && !messagingLimitTier) {
    // Blindagem Tech Provider (2026-09-30): esse é exatamente o formato que
    // um evento de RESTRIÇÃO/BAN de conta teria (não é quality/tier
    // reconhecido) -- o shape exato de ban/restrição da Meta nunca foi
    // observado neste projeto (não documentado publicamente de forma
    // estável), então em vez de tentar casar campos específicos que
    // poderiam nunca bater, tratamos QUALQUER account_update não
    // reconhecido como potencial restrição e alertamos o superadmin ativo
    // (não só um log passivo que dependeria de alguém abrir /admin/sistema
    // por acaso -- risco alto demais pra conta Tech Provider compartilhada).
    // payloadPreview computado uma única vez e reusado no console.warn e no
    // context do logError abaixo (achado de revisão de código, correção LOW).
    const payloadPreview = JSON.stringify(value).slice(0, 500)
    console.warn('[meta-whatsapp-webhook] account_update recebido sem quality_rating/current_limit reconhecível -- payload real:', payloadPreview)
    await logError(supabase, {
      functionName: 'meta-whatsapp-webhook/account-update',
      error: new Error('account_update sem quality_rating/current_limit reconhecível -- possível restrição/ban de conta'),
      context: { wabaId, payload: payloadPreview },
      severity: 'warning',
    })
    await notifyPlatformAdminsOfUnrecognizedAccountEvent(supabase, wabaId, payloadPreview)
    return
  }

  // org_id passou a ser selecionado junto com id (Bloco E, Task 2) -- antes
  // só era necessário pra gravar o patch em whatsapp_instances por id, mas a
  // reação nova (notificar/pausar campanhas) precisa da org dona da
  // instância, que não era buscada aqui.
  const phoneNumberId = (value as { metadata?: { phone_number_id?: string } }).metadata?.phone_number_id
  let instanceId: string | null = null
  let orgId: string | null = null
  if (phoneNumberId) {
    // Achado 2 (auditoria LOW, 2026-09-23): antes só `{ data }` era
    // destructurado -- uma falha real de infra (erro de rede/banco) ficava
    // indistinguível de "0 candidatas encontradas" nos logs. Mesmo padrão
    // de destructure+log já usado em pauseCampaignsForDegradedInstance logo
    // abaixo neste arquivo (directErr/multiErr).
    const { data, error: lookupByPhoneErr } = await supabase.from('whatsapp_instances').select('id, org_id')
      .eq('phone_number_id', phoneNumberId).eq('provider', 'meta_official').maybeSingle()
    if (lookupByPhoneErr) {
      console.error('[meta-whatsapp-webhook][account-update] falha ao buscar instância por phone_number_id:', lookupByPhoneErr.message)
    }
    instanceId = data?.id ?? null
    orgId = data?.org_id ?? null
  }
  if (!instanceId) {
    // Mesmo achado 2 -- ver comentário acima.
    const { data: candidates, error: lookupByWabaErr } = await supabase.from('whatsapp_instances').select('id, org_id')
      .eq('waba_id', wabaId).eq('provider', 'meta_official')
    if (lookupByWabaErr) {
      console.error('[meta-whatsapp-webhook][account-update] falha ao buscar instâncias por waba_id:', lookupByWabaErr.message)
    }
    if (candidates?.length === 1) {
      instanceId = candidates[0].id
      orgId = candidates[0].org_id ?? null
    } else {
      // Bloco 7 (Fase 2): esse caso não é raro -- é o esperado quando uma
      // org tem 2+ números na mesma WABA (o payload de account_update não
      // traz phone_number_id, só entry.id/waba_id) ou quando 0 instâncias
      // batem (waba_id desatualizado/instância removida). Antes, o evento
      // inteiro (incluindo um possível RED que pausaria campanhas) era
      // descartado só com console.warn, sem nenhuma visibilidade pra
      // ninguém -- agora fica visível em /admin/sistema via logError.
      console.warn(`[meta-whatsapp-webhook] account_update: não foi possível resolver instância única pra waba_id=${wabaId} (${candidates?.length ?? 0} candidatas) -- payload real:`, JSON.stringify(value).slice(0, 500))
      await logError(supabase, {
        functionName: 'meta-whatsapp-webhook/account-update',
        error: new Error(`account_update: não foi possível resolver instância única pra waba_id=${wabaId} (${candidates?.length ?? 0} candidatas)`),
        context: { wabaId, candidateCount: candidates?.length ?? 0, qualityRating, messagingLimitTier },
        severity: 'warning',
      })
      return
    }
  }

  // Achado 3 (auditoria LOW, 2026-09-23): account_update é WABA-wide e por
  // isso NUNCA passa pelo gate de phoneNumberId do laço principal em
  // index.ts (só messages/statuses passam por lá, com check_webhook_rate_limit
  // já aplicado) -- este handler ficava sem NENHUM teto de rate-limit por
  // instância. Reusa a mesma RPC/tabela do roteamento principal (migrations
  // 081/347), bucket próprio ('meta_account_update') pra não competir com o
  // orçamento de mensagens reais (kind='meta_message', limite 120/min).
  // Limite bem mais baixo aqui porque este evento nunca deveria repetir
  // dezenas de vezes por minuto pra uma mesma instância em uso legítimo (a
  // Meta não reporta mudança de qualidade com essa frequência).
  const { data: accountUpdateRateOk, error: accountUpdateRateErr } = await supabase.rpc('check_webhook_rate_limit', {
    p_instance_id: instanceId, p_kind: 'meta_account_update', p_limit: 30,
  })
  if (accountUpdateRateErr) {
    // Fail-open: uma falha transitória no rate limiter nunca deve suprimir
    // uma reação de proteção real (ex.: pausar campanhas por qualidade
    // RED) -- só loga e segue processando o evento normalmente.
    console.error('[meta-whatsapp-webhook][account-update] check_webhook_rate_limit falhou:', accountUpdateRateErr.message)
  } else if (accountUpdateRateOk === false) {
    console.warn(`[meta-whatsapp-webhook][account-update] rate limit excedido pra instância ${instanceId} -- evento ignorado`)
    return
  }

  const patch: Record<string, string> = {}
  if (qualityRating) patch.quality_rating = qualityRating
  if (messagingLimitTier) patch.messaging_limit_tier = messagingLimitTier
  const { error } = await supabase.from('whatsapp_instances').update(patch).eq('id', instanceId)
  if (error) console.error('[meta-whatsapp-webhook] falha ao gravar account_update:', error.message)

  // Bloco E (Task 2): reagir de verdade à mudança de qualidade, não só
  // gravar o valor. YELLOW só avisa (a org ainda pode disparar, mas o risco
  // de degradar mais existe); RED avisa E pausa automaticamente as
  // campanhas ativas que usam esta instância, pra proteger o número contra
  // suspensão definitiva pela Meta -- mesmo espírito de suspendOrg/deleteOrg
  // em admin-actions/index.ts, que já pausam campanhas 'enviando'/'agendada'
  // antes de tirar acesso (migration 371/487).
  if (qualityRating === 'YELLOW') {
    const { error: notifErr } = await supabase.from('notifications').insert({
      org_id: orgId,
      title: '⚠️ Qualidade do WhatsApp oficial caiu para Média',
      body: 'A Meta sinalizou queda na qualidade do número conectado. Considere reduzir o volume de disparos até a qualidade se recuperar, para evitar suspensão.',
      type: 'warning',
      link: '/configuracoes/conexoes',
      category: 'whatsapp',
    })
    if (notifErr) console.error('[meta-whatsapp-webhook] falha ao notificar qualidade YELLOW:', notifErr.message)
  }

  if (qualityRating === 'RED') {
    const { error: notifErr } = await supabase.from('notifications').insert({
      org_id: orgId,
      title: '🔴 WhatsApp oficial com qualidade Baixa — campanhas pausadas',
      body: 'A Meta classificou a qualidade deste número como Baixa. Para proteger o número contra suspensão, pausamos automaticamente as campanhas ativas que o utilizam. Revise o conteúdo/volume antes de retomar.',
      type: 'error',
      link: '/configuracoes/conexoes',
      category: 'whatsapp',
    })
    if (notifErr) console.error('[meta-whatsapp-webhook] falha ao notificar qualidade RED:', notifErr.message)

    // orgId só fica null se a instância em si não tiver org_id (não deveria
    // acontecer em produção, FK NOT NULL) -- guard defensivo pra nunca
    // chamar a pausa com um filtro `eq('org_id', null)` que não bloquearia
    // nada mas também não avisaria ninguém do motivo. `instanceId` já está
    // garantido não-nulo em tempo de execução neste ponto (o `return` no
    // bloco de resolução acima cobre o único caminho em que ficaria null),
    // mas o `deno check` não consegue provar isso sozinho -- reatribuições
    // vindas de `supabase: any` (candidates[0].id) fazem o narrowing do TS
    // voltar pro tipo declarado (`string | null`) em vez de string. O
    // `&& instanceId` abaixo é só pra satisfazer o type checker.
    if (orgId && instanceId) {
      await pauseCampaignsForDegradedInstance(supabase, instanceId, orgId)
    } else {
      console.warn(`[meta-whatsapp-webhook] instância ${instanceId} sem org_id resolvido -- não foi possível pausar campanhas automaticamente`)
    }
  }
}

// Pausa as campanhas ativas ('enviando'/'agendada', mesmo par de status usado
// por suspendOrg/deleteOrg em admin-actions/index.ts) que dependem da
// instância degradada -- cobre tanto o vínculo direto
// (campaigns.whatsapp_instance_id, modo legado single-instance) quanto o
// vínculo indireto via campaign_instance_configs (migration 199,
// multi-instância), que NUNCA populam campaigns.whatsapp_instance_id.
// deno-lint-ignore no-explicit-any
export async function pauseCampaignsForDegradedInstance(
  supabase: any,
  instanceId: string,
  orgId: string,
): Promise<void> {
  // Campanhas single-instance: vínculo direto em campaigns.whatsapp_instance_id.
  const { data: directCampaigns, error: directErr } = await supabase
    .from('campaigns')
    .select('id')
    .eq('org_id', orgId)
    .eq('whatsapp_instance_id', instanceId)
    .in('status', ['enviando', 'agendada'])

  if (directErr) {
    console.error('[meta-whatsapp-webhook] falha ao buscar campanhas single-instance pra pausar:', directErr.message)
  }

  // Campanhas multi-instância: vínculo via campaign_instance_configs.
  const { data: multiConfigs, error: multiErr } = await supabase
    .from('campaign_instance_configs')
    .select('campaign_id')
    .eq('instance_id', instanceId)

  if (multiErr) {
    console.error('[meta-whatsapp-webhook] falha ao buscar campaign_instance_configs pra pausar:', multiErr.message)
  }

  const multiCampaignIds = (multiConfigs ?? []).map((c: { campaign_id: string }) => c.campaign_id)
  let multiCampaigns: { id: string }[] = []
  if (multiCampaignIds.length > 0) {
    const { data, error } = await supabase
      .from('campaigns')
      .select('id')
      .eq('org_id', orgId)
      .in('id', multiCampaignIds)
      .in('status', ['enviando', 'agendada'])
    if (error) console.error('[meta-whatsapp-webhook] falha ao filtrar campanhas multi-instância pra pausar:', error.message)
    else multiCampaigns = data ?? []
  }

  const allIds = Array.from(new Set([
    ...(directCampaigns ?? []).map((c: { id: string }) => c.id),
    ...multiCampaigns.map((c) => c.id),
  ]))

  if (allIds.length === 0) return

  const { error: pauseErr } = await supabase
    .from('campaigns')
    .update({ status: 'pausada', pause_reason: 'quality_degraded' })
    .in('id', allIds)

  if (pauseErr) {
    console.error('[meta-whatsapp-webhook] falha ao pausar campanhas por qualidade degradada:', pauseErr.message)
  } else {
    console.log(`[meta-whatsapp-webhook] ${allIds.length} campanha(s) pausada(s) por qualidade RED (instância ${instanceId})`)
  }
}

// Alerta os superadmins da plataforma (não uma org específica -- este
// evento é WABA-wide e pode nem resolver pra uma org, ver o `return` no
// bloco de resolução de instância acima).
//
// DIVERGÊNCIA do plano original (Task C3, Step 1): superadmin NÃO é
// `profiles.role = 'platform_admin'` -- essa coluna nem ACEITA esse valor
// (CHECK constraint em profiles.role só permite 'owner'/'admin'/'member',
// migration 001_initial.sql:30). O mecanismo real, confirmado via grep nas
// migrations, é uma tabela dedicada: `public.platform_admins` (PK
// `user_id` referenciando auth.users(id), zero policy de RLS -- só
// acessível via service_role ou pela função SECURITY DEFINER
// `is_platform_admin()`, migrations 025_superadmin.sql/322_lockdown_is_platform_admin.sql).
// `notifications.org_id` é NOT NULL, então pra cada platform_admin
// resolvemos o org_id via `profiles` (profiles.id = auth.users.id =
// platform_admins.user_id, mesma FK usada em toda a base). O client
// `supabase` recebido aqui é sempre o service_role client (ver
// meta-whatsapp-webhook/index.ts), então a leitura de `platform_admins`
// (sem policy) funciona normalmente.
// Achado real (2026-09-30, por um subagente corrigindo outra coisa na mesma
// sessão): `notifications.category` tem CHECK restrito a ('leads',
// 'campanhas', 'whatsapp', 'billing', 'sistema') desde a migration 300 --
// 'meta_account_restriction_alert' (valor original, nunca testado contra
// Postgres real) violaria essa constraint e faria o INSERT abaixo falhar
// SEMPRE, silenciosamente (só `console.error`, nunca propaga) -- o alerta de
// restrição/ban de conta nunca teria chegado a um platform_admin de verdade.
// Fix: usa a categoria já aceita 'whatsapp' (mesma das notificações de
// qualidade YELLOW/RED logo acima) e distingue este alerta específico via
// `metadata->>'alert_type'`, usado tanto pro INSERT quanto pro dedup.
const ACCOUNT_RESTRICTION_ALERT_CATEGORY = 'whatsapp'
const ACCOUNT_RESTRICTION_ALERT_TYPE = 'account_restriction'
const ACCOUNT_RESTRICTION_DEDUP_WINDOW_HOURS = 1

// Achado real de auditoria (2026-09-30): esta função não tinha NENHUM
// rate-limit/dedup -- diferente do resto do arquivo (check_webhook_rate_limit
// pras notificações de qualidade YELLOW/RED logo abaixo) e do padrão irmão
// (_shared/whatsapp/notify-org-billing-failure.ts, dedup de 6h). Como o
// shape de um ban/restrição real da Meta NUNCA foi confirmado neste
// projeto, a condição de disparo é uma heurística ampla que pode capturar
// reentrega do MESMO webhook (padrão da Meta em timeout/non-200) ou algum
// evento benigno recorrente -- sem dedup, isso spammaria os platform_admins
// a cada entrega, treinando-os a ignorar um alerta que deveria ser raro e
// levado a sério sempre que aparecer. Janela mais curta (1h, não 6h) porque
// este alerta é mais crítico/raro por natureza -- ainda protege contra o
// caso real de reentrega em minutos, sem esconder um segundo evento
// genuinamente novo por tempo demais.
async function notifyPlatformAdminsOfUnrecognizedAccountEvent(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  wabaId: string,
  payloadPreview: string,
): Promise<void> {
  const { data: admins, error: adminsError } = await supabase
    .from('platform_admins')
    .select('user_id')
  if (adminsError) {
    console.error('[meta-whatsapp-webhook][account-update] falha ao buscar platform_admins pra alerta:', adminsError.message)
    return
  }
  const adminUserIds = (admins ?? []).map((a: { user_id: string }) => a.user_id)
  if (adminUserIds.length === 0) return

  const { data: adminProfiles, error: profilesError } = await supabase
    .from('profiles')
    .select('id, org_id')
    .in('id', adminUserIds)
  if (profilesError) {
    console.error('[meta-whatsapp-webhook][account-update] falha ao resolver org_id dos platform_admins:', profilesError.message)
    return
  }

  const since = new Date(Date.now() - ACCOUNT_RESTRICTION_DEDUP_WINDOW_HOURS * 60 * 60 * 1000).toISOString()

  for (const admin of adminProfiles ?? []) {
    const { data: recent, error: dedupErr } = await supabase
      .from('notifications')
      .select('id')
      .eq('org_id', admin.org_id)
      .eq('category', ACCOUNT_RESTRICTION_ALERT_CATEGORY)
      .eq('metadata->>alert_type', ACCOUNT_RESTRICTION_ALERT_TYPE)
      .gte('created_at', since)
      .limit(1)
      .maybeSingle()

    if (dedupErr) {
      console.error('[meta-whatsapp-webhook][account-update] falha ao checar dedup, notificando mesmo assim:', dedupErr.message)
    } else if (recent) {
      continue
    }

    const { error: notifErr } = await supabase.from('notifications').insert({
      org_id: admin.org_id,
      title: '🚨 Evento de conta não reconhecido da Meta — possível restrição/ban de WABA',
      body: `WABA ${wabaId} recebeu um account_update sem quality_rating/current_limit reconhecível — pode ser uma restrição ou banimento de conta. Payload: ${payloadPreview}`,
      type: 'error',
      link: '/admin/sistema',
      category: ACCOUNT_RESTRICTION_ALERT_CATEGORY,
      metadata: { alert_type: ACCOUNT_RESTRICTION_ALERT_TYPE },
    })
    if (notifErr) console.error('[meta-whatsapp-webhook][account-update] falha ao notificar platform_admin:', notifErr.message)
  }
}
