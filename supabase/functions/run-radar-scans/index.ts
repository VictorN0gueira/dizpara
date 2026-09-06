import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { SUBSCRIPTION_ERROR_MESSAGES } from '../_shared/subscription-guard.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

interface AutoAcceptCriteria {
  require_no_website?: boolean
  require_phone?: boolean
  min_rating?: number
  max_reviews?: number
  only_operational?: boolean
}

interface RadarMonitor {
  id: string
  org_id: string
  query: string
  location: string
  max_per_scan: number
  scan_interval_days: number
  auto_accept: boolean
  auto_accept_criteria: AutoAcceptCriteria
  auto_enroll_campaign_id: string | null
  auto_tag: string | null
  monthly_lead_cap: number | null
  combo_rotation_offset: number
}

interface ScanResult {
  id: string
  status: string
  inserted?: number
  autoAccepted?: number
  reason?: string
}

interface ScannedLead {
  id: string
  website: string | null
  phone: string | null
  rating: number | null
  review_count: number | null
  business_status: string | null
}

// Mesma lógica de fit usada no score client-side (Radar.tsx) — aqui só decide
// aceitar ou não, sem pontuação. Critérios ausentes = não restringem.
function matchesAutoAccept(lead: ScannedLead, criteria: AutoAcceptCriteria): boolean {
  if (criteria.require_no_website && lead.website) return false
  if (criteria.require_phone && !lead.phone) return false
  if (criteria.min_rating != null && (lead.rating ?? 0) < criteria.min_rating) return false
  if (criteria.max_reviews != null && (lead.review_count ?? 0) > criteria.max_reviews) return false
  // Fase 14 da auditoria (achado 14.9, decisão do usuário): antes, business_status
  // nulo passava pelo filtro como se fosse OPERATIONAL confirmado — o Google
  // frequentemente omite esse campo até pra negócios abertos, mas também pra
  // negócios fechados que ele ainda não atualizou. Decisão: nulo passa a ser
  // tratado como NÃO confirmado — não é auto-aceito, mas nada se perde (a
  // oportunidade fica 'pendente' na Caixa pra revisão manual).
  if (criteria.only_operational && lead.business_status !== 'OPERATIONAL') return false
  return true
}

// Heurística leve só pra ranquear o preview de destaques na notificação de scan
// (não precisa ser o score completo do client — só ordenar 3 nomes).
function previewScore(lead: ScannedLead): number {
  let score = 0
  if (!lead.website) score += 2
  if (lead.rating != null && lead.rating >= 4.5) score += 1
  return score
}

// Poucos monitores por chamada para não estourar o timeout da Edge Function.
// Cada monitor só fica "due" conforme seu scan_interval_days, então o cron pode
// rodar com frequência e ir drenando a fila aos poucos. Subiu de 3 pra 5 na
// migration 494 (cron também passou de */30 pra */5) — throughput real vem
// da frequência 6x maior, não de processar muito mais por execução (isso
// mantém cada execução curta e previsível). O limiar de alerta de backlog
// (BACKLOG_ALERT_THRESHOLD, abaixo) escala automaticamente com este valor.
const MAX_BATCH = 5

// Fase 14 da auditoria (achado 14.9): quando um monitor pausa por
// assinatura irregular ou cota esgotada, reagenda em 24h em vez do
// scan_interval_days inteiro — essas duas condições costumam se resolver em
// horas/dias (regularizar pagamento, novo ciclo, comprar top-up), não faz
// sentido esperar até 7+ dias pra checar de novo.
const PAUSED_RETRY_HOURS = 24

const MONITOR_SELECT = 'id, org_id, query, location, max_per_scan, scan_interval_days, auto_accept, auto_accept_criteria, auto_enroll_campaign_id, auto_tag, monthly_lead_cap, combo_rotation_offset'

// Múltiplos nichos/cidades por monitor (Task 2.4): query/location aceitam listas
// separadas por vírgula. Bound duro pra não deixar um monitor multiplicar demais
// as chamadas ao Google numa só varredura (3 nichos x 3 cidades = 9 combos, já
// generoso pro caso de uso — mais que isso é melhor virar monitores separados).
const MAX_TERMS_PER_FIELD = 3

function parseTerms(raw: string): string[] {
  return [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))].slice(0, MAX_TERMS_PER_FIELD)
}

// Varre 1 monitor de ponta a ponta: claim do lock, freios de assinatura/cota,
// chamada ao collect-leads, avaliação de auto-aceite, notificação + log, e
// sempre libera o lock e reagenda no finally. Usado tanto pelo lote do cron
// quanto pelo "Varrer agora" (Task 2.3) — mesmo comportamento nos dois casos.
async function processMonitor(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  m: RadarMonitor,
): Promise<ScanResult> {
  const nowIso = new Date().toISOString()

  // Claim atômico — só prossegue se ninguém pegou (scanning continua false)
  const { data: locked } = await supabase
    .from('radar_monitors')
    .update({ scanning: true, last_scan_at: nowIso })
    .eq('id', m.id)
    .eq('scanning', false)
    .select('id')
    .maybeSingle()

  if (!locked) {
    return { id: m.id, status: 'skipped', reason: 'claimed_by_other' }
  }

  // Agenda a próxima varredura para as 08:00 BRT (11:00 UTC) do dia-alvo
  // (now + intervalo). Ancorar num horário fixo dá previsibilidade ("toda
  // manhã / toda semana de manhã") em vez de depender da hora em que rodou —
  // inclusive quando o scan foi forçado via "Varrer agora".
  const intervalDays = m.scan_interval_days > 0 ? m.scan_interval_days : 7
  const target = new Date(Date.now() + intervalDays * 86_400_000)
  target.setUTCHours(11, 0, 0, 0) // 08:00 America/Sao_Paulo (UTC-3)
  // Fase 14 da auditoria (achado 14.9): `let`, não `const` — os freios de
  // assinatura/cota abaixo reagendam pra um retry CURTO em vez do intervalo
  // cheio, senão um monitor pausado por falta de cota só volta a varrer
  // depois de scan_interval_days (até 7+ dias), mesmo que a cota renove em
  // 1-2 dias.
  let nextScan = target.toISOString()

  // Declarado fora do try pra ficar acessível no finally, que sempre persiste
  // o offset da rotação de combos (mesmo sem mudança, quando o monitor não
  // chega a montar allCombos por ter falhado num freio anterior).
  let nextComboOffset = m.combo_rotation_offset

  try {
    // Freio 1: assinatura precisa estar ativa
    const { data: subStatus } = await supabase.rpc('check_subscription_active', { p_org_id: m.org_id })
    if (subStatus !== 'ok') {
      // Antes era totalmente silencioso (diferente dos freios de cota/teto abaixo,
      // que já avisam) — usuário só descobria checando /billing por conta própria.
      // Dedup: no máx. 1 aviso por org a cada 24h (evita repetir a cada monitor
      // pausado na mesma rodada do cron, e a cada nova rodada enquanto persistir).
      const windowStart = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      const { data: existingSubNotif } = await supabase
        .from('notifications')
        .select('id')
        .eq('org_id', m.org_id)
        .eq('link', '/billing')
        .eq('title', 'Radar pausado — assinatura irregular')
        .gte('created_at', windowStart)
        .limit(1)
        .maybeSingle()
      if (!existingSubNotif) {
        const subMsg = SUBSCRIPTION_ERROR_MESSAGES[subStatus as string] ?? 'Acesso não autorizado.'
        await supabase.from('notifications').insert({
          org_id: m.org_id,
          title: 'Radar pausado — assinatura irregular',
          body: `Seus monitores do Radar de Oportunidades pararam de varrer. ${subMsg}`,
          type: 'warning',
          link: '/billing',
        })
      }
      // Fase 14 (achado 14.9): retry em 24h em vez de esperar o intervalo
      // cheio — assinatura pode ser regularizada em horas, não semanas.
      nextScan = new Date(Date.now() + PAUSED_RETRY_HOURS * 3_600_000).toISOString()
      return { id: m.id, status: 'paused', reason: `subscription:${subStatus}` }
    }

    // Freio 2: precisa ter cota de leads (sem cota → não chama o Google)
    const { data: org } = await supabase
      .from('organizations')
      .select('leads_used, leads_limit, extra_leads, leads_cycle_start')
      .eq('id', m.org_id)
      .maybeSingle()

    const remaining = org
      ? Math.max(0, (org.leads_limit ?? 0) - (org.leads_used ?? 0)) + (org.extra_leads ?? 0)
      : 0
    if (remaining <= 0) {
      // Avisa no app que o Radar pausou por falta de cota — hoje isso era
      // silencioso. Dedup: no máx. 1 aviso por ciclo por org (não 1 por
      // monitor pausado), checando se já existe notificação equivalente
      // desde o início do ciclo atual de leads. Sem leads_cycle_start (não
      // deveria acontecer — só há cota esgotada após consumo, que sempre
      // seta o ciclo — mas por segurança cai pra uma janela de 24h em vez
      // de inserir sem nenhum dedup).
      const cycleStart = org?.leads_cycle_start ?? new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      if (!org?.leads_cycle_start) {
        console.warn(`[run-radar-scans] org ${m.org_id} sem leads_cycle_start ao pausar por no_quota — usando janela de 24h no dedup`)
      }
      const { data: existing } = await supabase
        .from('notifications')
        .select('id')
        .eq('org_id', m.org_id)
        .eq('link', '/billing#topup')
        .gte('created_at', cycleStart)
        .limit(1)
        .maybeSingle()
      if (!existing) {
        await supabase.from('notifications').insert({
          org_id: m.org_id,
          title: 'Radar pausado — cota de leads esgotada',
          body: 'Seus monitores do Radar de Oportunidades pararam de varrer porque a cota de leads deste ciclo acabou. Compre um pacote extra pra continuar recebendo oportunidades novas.',
          type: 'warning',
          link: '/billing#topup',
        })
      }
      // Fase 14 (achado 14.9): retry em 24h — a cota pode renovar em 1-2
      // dias (novo ciclo/top-up), não precisa esperar o intervalo cheio do
      // monitor (até 7+ dias) pra voltar a checar.
      nextScan = new Date(Date.now() + PAUSED_RETRY_HOURS * 3_600_000).toISOString()
      return { id: m.id, status: 'paused', reason: 'no_quota' }
    }

    // Freio 3: teto mensal do monitor (Task 2.5) — opcional, conta desde o início
    // do ciclo de leads da ORG (não é um contador próprio do monitor; simplesmente
    // reusa o mesmo início de ciclo já usado pela cota geral).
    let monthlyBudget = remaining
    if (m.monthly_lead_cap != null) {
      const cycleStart = org?.leads_cycle_start ?? new Date(Date.now() - 30 * 86_400_000).toISOString()
      const { count: usedThisCycle } = await supabase
        .from('leads')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', m.org_id)
        .eq('radar_monitor_id', m.id)
        .gte('created_at', cycleStart)
      const capRemaining = Math.max(0, m.monthly_lead_cap - (usedThisCycle ?? 0))
      if (capRemaining <= 0) {
        await supabase.from('notifications').insert({
          org_id: m.org_id,
          title: 'Radar: teto do monitor atingido',
          body: `O monitor "${m.query}${m.location ? ` em ${m.location}` : ''}" atingiu o teto de ${m.monthly_lead_cap} leads deste ciclo e vai pausar até o próximo.`,
          type: 'info',
          link: '/radar',
        })
        return { id: m.id, status: 'paused', reason: 'monthly_cap_reached' }
      }
      monthlyBudget = Math.min(monthlyBudget, capRemaining)
    }

    // Múltiplos nichos/cidades (Task 2.4): query/location podem ser listas
    // separadas por vírgula — vira o produto cartesiano de combos, dividindo o
    // orçamento (max_per_scan, já contido pela cota da org e pelo teto do monitor)
    // entre eles. Roda em SÉRIE (não em paralelo) de propósito: assim, cada
    // combo já vê no banco os place_ids que o combo anterior acabou de inserir
    // nesta mesma varredura, e o dedup de sempre (índice único por org+source_id)
    // cobre sobreposição entre cidades vizinhas sem precisar de um Set extra aqui.
    const queryTerms = parseTerms(m.query)
    const locationTerms = parseTerms(m.location)
    const allCombos = queryTerms.flatMap(q => locationTerms.map(loc => ({ q, loc })))
    const totalBudget = Math.min(m.max_per_scan, monthlyBudget)
    // Nunca gasta mais que totalBudget: se há mais combos do que orçamento, roda só
    // N (1 cada) e deixa o resto pra próxima varredura — em vez de forçar um
    // mínimo de 1 por combo e ultrapassar a cota/teto configurados.
    const comboCount = Math.max(1, Math.min(allCombos.length, totalBudget))
    // Rotação (round-robin): retoma de onde a varredura anterior parou, em vez
    // de sempre pegar allCombos[0..N] — senão combos além do orçamento nunca
    // eram varridos, pra sempre. combo_rotation_offset persiste no finally.
    const startOffset = allCombos.length > 0 ? m.combo_rotation_offset % allCombos.length : 0
    const combos = allCombos.length > 0
      ? Array.from({ length: comboCount }, (_, i) => allCombos[(startOffset + i) % allCombos.length])
      : []
    nextComboOffset = allCombos.length > 0 ? (startOffset + comboCount) % allCombos.length : 0
    const perCombo = Math.max(1, Math.floor(totalBudget / combos.length))
    if (combos.length < allCombos.length) {
      console.warn(`[run-radar-scans] monitor ${m.id}: orçamento (${totalBudget}) menor que o nº de combos (${allCombos.length}) — rodando ${combos.length} combo(s) a partir do índice ${startOffset} nesta varredura`)
    }

    let inserted = 0
    let totalSkipped = 0
    let insertedIds: string[] = []
    const comboErrors: string[] = []

    for (const combo of combos) {
      try {
        const res = await fetch(`${SUPABASE_URL}/functions/v1/collect-leads`, {
          method: 'POST',
          // X-Internal-Token é o que faz collect-leads reconhecer isto como chamada
          // de serviço (isInternalCall=true) e usar org_id do body — SEM esse header,
          // collect-leads cai no modo "usuário" e tenta supabase.auth.getUser(SERVICE_KEY),
          // que falha com Unauthorized (service_role não é um JWT de sessão de usuário).
          // Esse era o motivo real de toda varredura (cron e "Varrer agora") falhar.
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${SERVICE_KEY}`,
            'X-Internal-Token': INTERNAL_FUNCTION_TOKEN,
          },
          body: JSON.stringify({
            org_id: m.org_id,
            query: combo.q,
            location: combo.loc,
            maxResults: perCombo,
            radar_monitor_id: m.id,
          }),
          // 90s: o collect-leads em modo radar faz poucas chamadas ao Google
          // (max_per_scan ≤ 50 → ~1-4 buscas), mas com paginação (2s entre páginas)
          // + Place Details pode passar de 55s. Abortar cedo descolaria a contagem:
          // o collect-leads continuaria inserindo e consumindo cota do lado dele,
          // enquanto aqui marcaríamos 'failed' sem notificar nem logar. 90s cobre o pior caso.
          signal: AbortSignal.timeout(90_000),
        })
        const json = await res.json() as Record<string, unknown>
        if (!res.ok) throw new Error(String(json.error ?? `Erro ${res.status}`))
        inserted += Number(json.inserted ?? 0)
        // collect-leads já contava skipped=duplicatas contra a cota da org (comentário
        // "consumedSlots = insertedCount + totalSkipped") — só nunca era comunicado no
        // modo Radar (a notificação de skipped normal é pulada de propósito quando
        // radar_monitor_id está setado). Acumula aqui pra incluir na notificação abaixo.
        totalSkipped += Number(json.skipped ?? 0)
        if (Array.isArray(json.inserted_ids)) insertedIds.push(...(json.inserted_ids as string[]))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        await logError(supabase, { functionName: 'run-radar-scans', error: err, orgId: m.org_id })
        console.error(`[run-radar-scans] combo "${combo.q}"/"${combo.loc}" do monitor ${m.id} falhou:`, msg)
        comboErrors.push(`${combo.q}/${combo.loc}: ${msg}`)
      }
    }

    // Só falha o monitor inteiro se TODOS os combos falharam — um combo ruim
    // (ex.: cidade inválida) não deve derrubar os outros que funcionaram.
    if (comboErrors.length === combos.length) {
      throw new Error(comboErrors.join(' | '))
    }

    // Falha PARCIAL (alguns combos ok, outros não) antes ficava sem nenhum sinal —
    // o monitor reportava 'completed' com 1 nicho/cidade permanentemente quebrado
    // e ninguém percebia. Notifica (sem lançar — os combos que funcionaram já
    // inseriram leads normalmente). Dedup: 1 aviso por monitor a cada 24h.
    if (comboErrors.length > 0) {
      const windowStart = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      const { data: existingPartialNotif } = await supabase
        .from('notifications')
        .select('id')
        .eq('org_id', m.org_id)
        .eq('link', '/radar')
        .eq('title', 'Radar: falha parcial no monitor')
        .gte('created_at', windowStart)
        .limit(1)
        .maybeSingle()
      if (!existingPartialNotif) {
        await supabase.from('notifications').insert({
          org_id: m.org_id,
          title: 'Radar: falha parcial no monitor',
          body: `O monitor "${m.query}${m.location ? ` em ${m.location}` : ''}" teve ${comboErrors.length} de ${combos.length} combinação(ões) de nicho/cidade falhando nesta varredura: ${comboErrors.join(' | ')}. As demais funcionaram normalmente.`,
          type: 'warning',
          link: '/radar',
        })
      }
    }

    // Busca 1x os achados desta varredura — reusado pra avaliar auto-aceite
    // E pra montar o preview de destaques da notificação (sem query extra).
    let freshLeads: (ScannedLead & { name: string })[] = []
    if (insertedIds.length > 0) {
      const { data } = await supabase
        .from('leads')
        .select('id, name, website, phone, rating, review_count, business_status')
        .in('id', insertedIds)
      freshLeads = (data ?? []) as (ScannedLead & { name: string })[]
    }

    // Auto-aceite: avalia só os achados desta varredura contra os critérios do
    // monitor. Quem não bate fica 'pendente' na Caixa — já contou cota (Modelo A),
    // o auto-aceite só decide o destino de quem entra automaticamente.
    let autoAccepted = 0
    if (m.auto_accept && freshLeads.length > 0) {
      const matchingIds = freshLeads
        .filter(lead => matchesAutoAccept(lead, m.auto_accept_criteria ?? {}))
        .map(lead => lead.id)
      if (matchingIds.length > 0) {
        const { data: acceptedCount, error: acceptErr } = await supabase.rpc('radar_accept_opportunity_srv', {
          p_org_id: m.org_id,
          p_lead_ids: matchingIds,
          p_tag: m.auto_tag || null,
          p_campaign_id: m.auto_enroll_campaign_id || null,
        })
        if (acceptErr) console.error(`[run-radar-scans] auto-aceite falhou no monitor ${m.id}:`, acceptErr.message)
        else autoAccepted = Number(acceptedCount ?? 0)
      }
    }

    // Notifica + registra no log da org só quando há achados (evita ruído).
    if (inserted > 0) {
      const autoSuffix = autoAccepted > 0
        ? ` ${autoAccepted} já ${autoAccepted > 1 ? 'foram' : 'foi'} aceito${autoAccepted > 1 ? 's' : ''} automaticamente.`
        : ''
      const skippedSuffix = totalSkipped > 0
        ? ` ${totalSkipped} duplicado${totalSkipped > 1 ? 's' : ''} também consumi${totalSkipped > 1 ? 'ram' : 'u'} cota (a consulta foi feita).`
        : ''
      // Preview dos top achados — heurística leve (sem site pontua mais, nota alta
      // pontua um pouco) só pra ordenar o destaque na notificação; não é o score
      // completo calculado no client (que também considera offer_type do monitor).
      const top3 = [...freshLeads]
        .sort((a, b) => previewScore(b) - previewScore(a))
        .slice(0, 3)
        .map(l => l.name)
      const highlightSuffix = top3.length > 0 ? ` Destaques: ${top3.join(', ')}.` : ''
      await supabase.from('notifications').insert({
        org_id: m.org_id,
        title: `🎯 ${inserted} novo${inserted > 1 ? 's' : ''} negócio${inserted > 1 ? 's' : ''} no Radar`,
        body: `O monitor "${m.query}${m.location ? ` em ${m.location}` : ''}" encontrou ${inserted} oportunidade${inserted > 1 ? 's' : ''} nova${inserted > 1 ? 's' : ''}.${autoSuffix}${skippedSuffix}${highlightSuffix} Revise na Caixa de Oportunidades.`,
        type: 'success',
        link: '/radar',
      })
      // Log de atividade da org (varredura executada com achados)
      await supabase.rpc('log_org_event', {
        p_org_id: m.org_id,
        p_actor_id: null,
        p_event_type: 'radar_scan_completed',
        p_entity_name: m.query,
        p_metadata: { found: inserted, auto_accepted: autoAccepted, location: m.location },
      })
    } else if (totalSkipped > 0) {
      // Achou só duplicatas (0 leads novos) — sem isso, ficava indistinguível de uma
      // varredura que realmente não encontrou nada, mesmo tendo consumido cota da org.
      await supabase.from('notifications').insert({
        org_id: m.org_id,
        title: 'Radar: varredura sem novidades',
        body: `O monitor "${m.query}${m.location ? ` em ${m.location}` : ''}" encontrou ${totalSkipped} resultado${totalSkipped > 1 ? 's' : ''} nesta varredura, mas ${totalSkipped > 1 ? 'todos já eram' : 'já era'} conhecido${totalSkipped > 1 ? 's' : ''} (duplicado${totalSkipped > 1 ? 's' : ''}). A consulta foi feita e consumiu cota normalmente.`,
        type: 'info',
        link: '/radar',
      })
    }

    return { id: m.id, status: 'completed', inserted, autoAccepted }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    await logError(supabase, { functionName: 'run-radar-scans', error: err, orgId: m.org_id })
    console.error(`[run-radar-scans] monitor ${m.id} falhou:`, errMsg)
    // Antes só ia pro console do container efêmero — ninguém lê. Um monitor podia
    // ficar quebrado (chave do Maps inválida, cidade não reconhecida, etc.) por
    // meses sem nenhum aviso. Dedup: no máx. 1 aviso por monitor a cada 24h (cobre
    // tanto o cron semanal quanto cliques repetidos em "Varrer agora").
    const windowStart = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
    const { data: existingFailNotif } = await supabase
      .from('notifications')
      .select('id')
      .eq('org_id', m.org_id)
      .eq('link', '/radar')
      .eq('title', 'Radar: monitor com falha')
      .gte('created_at', windowStart)
      .limit(1)
      .maybeSingle()
    if (!existingFailNotif) {
      await supabase.from('notifications').insert({
        org_id: m.org_id,
        title: 'Radar: monitor com falha',
        body: `O monitor "${m.query}${m.location ? ` em ${m.location}` : ''}" falhou ao varrer: ${errMsg}. Ele vai tentar novamente na próxima varredura agendada.`,
        type: 'warning',
        link: '/radar',
      })
    }
    return { id: m.id, status: 'failed', reason: errMsg }
  } finally {
    // Sempre libera o lock e reagenda — falha não trava o monitor para sempre.
    // combo_rotation_offset também sempre persiste (mesmo em falha/pausa): se
    // não mudou (freio anterior a montar allCombos), grava o mesmo valor —
    // idempotente, não desfaz progresso de rotação já persistido antes.
    await supabase
      .from('radar_monitors')
      .update({ scanning: false, next_scan_at: nextScan, combo_rotation_offset: nextComboOffset })
      .eq('id', m.id)
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // 3 formas de autenticar:
  //  1) X-Internal-Token (EF→EF) — usado por chamadas server-to-server.
  //  2) Bearer CRON_SECRET — usado pelo pg_cron (trigger_radar_scans). Nunca
  //     SERVICE_KEY, pra qualquer detentor do service role não poder acionar
  //     scans arbitrários.
  //  3) Bearer <JWT de usuário> + { monitor_id } no body — "Varrer agora"
  //     (Task 2.3): força a varredura de UM monitor da própria org do usuário,
  //     ignorando next_scan_at (mas respeitando o lock scanning e um rate limit).
  const internalToken = req.headers.get('x-internal-token') ?? ''
  const auth = req.headers.get('Authorization') ?? ''
  const validBearer = [CRON_SECRET].filter(Boolean).map(t => `Bearer ${t}`)
  const okInternal = INTERNAL_FUNCTION_TOKEN !== '' && internalToken === INTERNAL_FUNCTION_TOKEN
  const okCronBearer = auth !== '' && validBearer.includes(auth)

  let manualOrgId: string | null = null
  if (!okInternal && !okCronBearer && auth) {
    const anonClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      global: { headers: { Authorization: auth } },
    })
    const { data: { user } } = await anonClient.auth.getUser(auth.replace(/^Bearer\s+/i, ''))
    if (user) {
      const svc = createClient(SUPABASE_URL, SERVICE_KEY)
      const { data: profile } = await svc.from('profiles').select('org_id').eq('id', user.id).single()
      manualOrgId = profile?.org_id ?? null
    }
  }

  if (!okInternal && !okCronBearer && !manualOrgId) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  let body: { monitor_id?: string } = {}
  try { body = await req.json() } catch { /* corpo vazio (ex.: chamada de teste) — segue com {} */ }

  try {
    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

    // ── "Varrer agora": 1 monitor específico, da própria org do usuário ────────
    if (manualOrgId && body.monitor_id) {
      const { data: m } = await supabase
        .from('radar_monitors')
        .select(`${MONITOR_SELECT}, active`)
        .eq('id', body.monitor_id)
        .eq('org_id', manualOrgId) // nunca confia em org_id do body — só o da org resolvida pelo JWT
        .maybeSingle()

      if (!m) {
        return new Response(JSON.stringify({ error: 'Monitor não encontrado' }), {
          status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      if (!m.active) {
        return new Response(JSON.stringify({ error: 'Monitor está pausado — ative-o antes de varrer' }), {
          status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

      // Rate limit: no máx. 1 varredura manual por monitor a cada 5 min — contém
      // o custo de API do Google mesmo se o usuário clicar "Varrer agora" repetido.
      const RATE_LIMIT_WINDOW_SECONDS = 300
      const { data: rateOk } = await supabase.rpc('check_rate_limit', {
        p_key: `radar-scan-now:${m.id}`, p_max: 1, p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
      })
      if (rateOk === false) {
        // Diz quanto falta pro usuário não fechar "clicou e não aconteceu nada" —
        // sem isso a única pista era um texto genérico de "aguarde alguns minutos".
        const { data: counter } = await supabase
          .from('rate_limit_counters')
          .select('window_start')
          .eq('key', `radar-scan-now:${m.id}`)
          .maybeSingle()
        const elapsedSeconds = counter?.window_start
          ? Math.floor((Date.now() - new Date(counter.window_start).getTime()) / 1000)
          : 0
        const retryAfterSeconds = Math.max(1, RATE_LIMIT_WINDOW_SECONDS - elapsedSeconds)
        return new Response(JSON.stringify({
          error: 'Aguarde alguns minutos antes de varrer este monitor de novo.',
          retry_after_seconds: retryAfterSeconds,
        }), {
          status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

      const result = await processMonitor(supabase, m as RadarMonitor)
      // Sanitiza o motivo antes de expor ao usuário: 'failed' pode conter texto
      // de erro interno (Google/Supabase) que nunca era exposto quando esse
      // resultado só circulava internamente (caminho do cron). 'paused'/'skipped'
      // usam motivos com valores fixos e conhecidos — sempre seguros de mostrar.
      const safeResult = result.status === 'failed' ? { ...result, reason: 'Erro ao varrer — tente novamente em alguns minutos.' } : result
      return new Response(JSON.stringify({ processed: 1, results: [safeResult] }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // ── Lote do cron: monitores ativos e vencidos ───────────────────────────────
    if (!okInternal && !okCronBearer) {
      // Chegou aqui com um JWT válido mas sem monitor_id — não é um uso válido.
      return new Response(JSON.stringify({ error: 'monitor_id é obrigatório para varredura manual' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const nowIso = new Date().toISOString()

    // Reset de locks órfãos: monitor preso em scanning=true há mais de 1h
    // (invocação anterior crashou antes de liberar). Inclui last_scan_at NULL —
    // em SQL, "NULL < x" é NULL (falso), então sem o is.null um monitor travado
    // sem nunca ter varrido ficaria preso para sempre.
    const orphanCutoff = new Date(Date.now() - 60 * 60_000).toISOString()
    await supabase
      .from('radar_monitors')
      .update({ scanning: false })
      .eq('scanning', true)
      .or(`last_scan_at.lt.${orphanCutoff},last_scan_at.is.null`)

    // Migration 494: radar_due_monitors_fair() faz o mesmo filtro (active,
    // !scanning, next_scan_at vencido) mas em rodízio por org (mesmo padrão
    // de claim_pending_flow_runs) — uma org com muitos monitores atrasados
    // não trava mais as de outras orgs. É só-de-leitura (não muda nenhuma
    // linha); a lógica de claim atômico em processMonitor() continua igual.
    const { data: fairIds } = await supabase.rpc('radar_due_monitors_fair', { p_limit: MAX_BATCH })
    const orderedIds = (fairIds ?? []).map((r: { id: string }) => r.id)
    let due: RadarMonitor[] = []
    if (orderedIds.length > 0) {
      const { data: dueRows } = await supabase
        .from('radar_monitors')
        .select(MONITOR_SELECT)
        .in('id', orderedIds)
      // .in() não garante a ordem — reordena pela ordem justa que a RPC já calculou.
      const byId = new Map((dueRows ?? []).map((m: RadarMonitor) => [m.id, m]))
      due = orderedIds.map((id: string) => byId.get(id)).filter(Boolean) as RadarMonitor[]
    }

    if (!due?.length) {
      return new Response(JSON.stringify({ processed: 0 }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Fase 9 da auditoria: cron roda a cada 30min processando só MAX_BATCH=3
    // monitores por vez (144/dia) — se a base de monitores vencidos crescer
    // além disso, next_scan_at atrasa indefinidamente sem nenhum sinal.
    // Reporta ao Sentry (canal de observabilidade da Fase 8) quando o total
    // de vencidos passa de um múltiplo generoso do lote — nunca bloqueia o
    // processamento normal, só avisa que o backlog está crescendo.
    const BACKLOG_ALERT_THRESHOLD = MAX_BATCH * 10
    const { count: totalDue } = await supabase
      .from('radar_monitors')
      .select('id', { count: 'exact', head: true })
      .eq('active', true)
      .eq('scanning', false)
      .lte('next_scan_at', nowIso)
    if ((totalDue ?? 0) > BACKLOG_ALERT_THRESHOLD) {
      await reportToSentry(new Error(`Radar: backlog de monitores vencidos (${totalDue} > ${BACKLOG_ALERT_THRESHOLD})`), {
        functionName: 'run-radar-scans',
        extra: { totalDue, maxBatch: MAX_BATCH },
      })
    }

    // Proteção nova (pedida explicitamente): com MAX_BATCH=5 e combos que
    // podem esperar até 90s cada na fila do Google, o pior caso teórico de
    // um lote poderia se aproximar do timeout da Edge Function. Corta o
    // lote no meio se estiver demorando demais — o monitor não processado
    // NUNCA foi reivindicado (scanning continua false), então ele aparece
    // de novo na próxima consulta de radar_due_monitors_fair(), 5 min
    // depois (não 30 como antes da migration 494).
    const TIME_BUDGET_MS = 100_000
    const batchStartedAt = Date.now()
    const results: ScanResult[] = []
    for (const m of due) {
      if (Date.now() - batchStartedAt > TIME_BUDGET_MS) {
        console.log(`[run-radar-scans] orçamento de tempo esgotado (${TIME_BUDGET_MS}ms) — parando lote em ${results.length}/${due.length}, restante fica pro próximo tick`)
        break
      }
      results.push(await processMonitor(supabase, m))
    }

    return new Response(JSON.stringify({ processed: results.length, results }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('run-radar-scans error:', err)
    return new Response(JSON.stringify({ error: 'Erro interno' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
