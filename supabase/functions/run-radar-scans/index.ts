import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

interface RadarMonitor {
  id: string
  org_id: string
  query: string
  location: string
  max_per_scan: number
  scan_interval_days: number
}

// Poucos monitores por chamada para não estourar o timeout da Edge Function.
// Cada monitor só fica "due" conforme seu scan_interval_days, então o cron pode
// rodar com frequência e ir drenando a fila aos poucos.
const MAX_BATCH = 3

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Apenas chamadas internas. O cron (pg_net) envia X-Internal-Token do Vault.
  // Bearer aceita apenas CRON_SECRET (não SERVICE_KEY) para evitar que qualquer
  // detentor do service role key acione scans arbitrários. Chamadas EF→EF devem
  // usar X-Internal-Token com INTERNAL_FUNCTION_TOKEN.
  const internalToken = req.headers.get('x-internal-token') ?? ''
  const auth = req.headers.get('Authorization') ?? ''
  const validBearer = [CRON_SECRET].filter(Boolean).map(t => `Bearer ${t}`)
  const okInternal = INTERNAL_FUNCTION_TOKEN !== '' && internalToken === INTERNAL_FUNCTION_TOKEN
  const okBearer = auth !== '' && validBearer.includes(auth)
  if (!okInternal && !okBearer) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  try {
    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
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

    // Monitores ativos e vencidos
    const { data: due } = await supabase
      .from('radar_monitors')
      .select('id, org_id, query, location, max_per_scan, scan_interval_days')
      .eq('active', true)
      .eq('scanning', false)
      .lte('next_scan_at', nowIso)
      .order('next_scan_at', { ascending: true })
      .limit(MAX_BATCH)

    if (!due?.length) {
      return new Response(JSON.stringify({ processed: 0 }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const results: { id: string; status: string; inserted?: number; reason?: string }[] = []

    for (const m of due as RadarMonitor[]) {
      // Claim atômico — só prossegue se ninguém pegou (scanning continua false)
      const { data: locked } = await supabase
        .from('radar_monitors')
        .update({ scanning: true, last_scan_at: nowIso })
        .eq('id', m.id)
        .eq('scanning', false)
        .select('id')
        .maybeSingle()

      if (!locked) {
        results.push({ id: m.id, status: 'skipped', reason: 'claimed_by_other' })
        continue
      }

      // Agenda a próxima varredura para as 08:00 BRT (11:00 UTC) do dia-alvo
      // (now + intervalo). Ancorar num horário fixo dá previsibilidade ("toda
      // manhã / toda semana de manhã") em vez de depender da hora em que rodou.
      const intervalDays = m.scan_interval_days > 0 ? m.scan_interval_days : 7
      const target = new Date(Date.now() + intervalDays * 86_400_000)
      target.setUTCHours(11, 0, 0, 0) // 08:00 America/Sao_Paulo (UTC-3)
      const nextScan = target.toISOString()

      try {
        // Freio 1: assinatura precisa estar ativa
        const { data: subStatus } = await supabase.rpc('check_subscription_active', { p_org_id: m.org_id })
        if (subStatus !== 'ok') {
          results.push({ id: m.id, status: 'paused', reason: `subscription:${subStatus}` })
          continue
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
          results.push({ id: m.id, status: 'paused', reason: 'no_quota' })
          continue
        }

        // Varredura: chama collect-leads em modo Radar (desconta cota, marca pendente,
        // dedup por place_id contra busca manual e outros monitores, suprime lead_created).
        const res = await fetch(`${SUPABASE_URL}/functions/v1/collect-leads`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_KEY}` },
          body: JSON.stringify({
            org_id: m.org_id,
            query: m.query,
            location: m.location,
            maxResults: Math.min(m.max_per_scan, remaining),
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

        const inserted = Number(json.inserted ?? 0)

        // Notifica + registra no log da org só quando há achados (evita ruído).
        if (inserted > 0) {
          await supabase.from('notifications').insert({
            org_id: m.org_id,
            title: `🎯 ${inserted} novo${inserted > 1 ? 's' : ''} negócio${inserted > 1 ? 's' : ''} no Radar`,
            body: `O monitor "${m.query}${m.location ? ` em ${m.location}` : ''}" encontrou ${inserted} oportunidade${inserted > 1 ? 's' : ''} nova${inserted > 1 ? 's' : ''}. Revise na Caixa de Oportunidades.`,
            type: 'success',
            link: '/radar',
          })
          // Log de atividade da org (varredura executada com achados)
          await supabase.rpc('log_org_event', {
            p_org_id: m.org_id,
            p_actor_id: null,
            p_event_type: 'radar_scan_completed',
            p_entity_name: m.query,
            p_metadata: { found: inserted, location: m.location },
          })
        }

        results.push({ id: m.id, status: 'completed', inserted })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        console.error(`[run-radar-scans] monitor ${m.id} falhou:`, errMsg)
        results.push({ id: m.id, status: 'failed', reason: errMsg })
      } finally {
        // Sempre libera o lock e reagenda — falha não trava o monitor para sempre.
        await supabase
          .from('radar_monitors')
          .update({ scanning: false, next_scan_at: nextScan })
          .eq('id', m.id)
      }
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
