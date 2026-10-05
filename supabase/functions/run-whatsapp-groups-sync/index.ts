// Sincronização diária automática de grupos de WhatsApp — antes só existia o
// botão manual "Atualizar grupos" (fetch-whatsapp-groups), então metadados
// (participantes, admins, foto, grupos removidos) desatualizavam indefinidamente
// entre cliques. Disparada por pg_cron (327_whatsapp_groups_sync_cron.sql),
// 1x/dia às 09:00 UTC (06:00 BRT) — frequência escolhida pelo usuário.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { EVO_URL, EVO_KEY, validateEvoUrl, syncWhatsappGroupsForInstance } from '../_shared/whatsapp-groups-sync.ts'
import { logError } from '../_shared/log-error.ts'
import { createOrgPaymentChecker } from '../_shared/org-payment-checker.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

// Teto de instâncias processadas por execução — defensivo (escala atual da
// plataforma é de poucas dezenas de instâncias conectadas), mesmo espírito
// do MAX_BATCH do run-radar-scans. Cron roda 1x/dia, então mesmo se houver
// mais que isso, a próxima execução pega o restante — não há necessidade de
// um mecanismo de "arrastar" como o do Radar (cadência muito mais rara).
const MAX_INSTANCES_PER_RUN = 100

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_FUNCTION_TOKEN || internalToken !== INTERNAL_FUNCTION_TOKEN) {
    console.warn('[run-whatsapp-groups-sync] token rejeitado')
    return new Response(JSON.stringify({ error: 'Forbidden — server-to-server only' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Fase 30.4: ORDER BY por cursor real — sem isso, LIMIT sem ordenação não
  // garante rotação (acima de MAX_INSTANCES_PER_RUN, instâncias excedentes
  // podiam nunca ser sincronizadas). `groups_synced_at ASC NULLS FIRST`
  // prioriza quem nunca sincronizou ou sincronizou há mais tempo — mesmo
  // princípio de cursor usado em run-radar-scans (next_scan_at ASC).
  const { data: instances, error: instErr } = await supabase
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, evolution_url, evolution_key')
    .eq('status', 'connected')
    .order('groups_synced_at', { ascending: true, nullsFirst: true })
    .limit(MAX_INSTANCES_PER_RUN)

  if (instErr) {
    console.error('[run-whatsapp-groups-sync] erro ao buscar instâncias:', instErr.message)
    return new Response(JSON.stringify({ error: 'Falha ao buscar instâncias' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const results: { instance_id: string; org_id: string; synced: number; removed: number; error?: string; skipped?: string }[] = []

  // Pagamento em dia (Fase A3c, 2026-10-04): o cron não tem JWT de usuário, então nem o portão de RLS nem o
  // guard de usuário valem aqui — sem esta checagem uma org cancelada/inadimplente seguia sincronizando
  // grupos (chamada à Evolution). Fail-closed; uma consulta por org (cache do verificador).
  const isOrgPaid = createOrgPaymentChecker(supabase)

  for (const inst of instances ?? []) {
    try {
      if (!(await isOrgPaid(inst.org_id))) {
        // Cai no `finally`, que carimba groups_synced_at: sem isso uma org sem pagamento ficaria no topo do
        // cursor para sempre e impediria a rotação de chegar às demais.
        results.push({ instance_id: inst.id, org_id: inst.org_id, synced: 0, removed: 0, skipped: 'payment_not_ok' })
        continue
      }
      const evoUrl = validateEvoUrl(inst.evolution_url || EVO_URL)
      const evoKey = inst.evolution_key || EVO_KEY
      const result = await syncWhatsappGroupsForInstance(supabase, {
        orgId: inst.org_id,
        instanceId: inst.id,
        instanceName: inst.instance_name,
        evoUrl,
        evoKey,
      })
      results.push({ instance_id: inst.id, org_id: inst.org_id, ...result })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await logError(supabase, { functionName: 'run-whatsapp-groups-sync', error: err, orgId: inst.org_id })
      console.error(`[run-whatsapp-groups-sync] instância ${inst.id} falhou:`, msg)
      results.push({ instance_id: inst.id, org_id: inst.org_id, synced: 0, removed: 0, error: msg })
    } finally {
      // Marca como processada mesmo em erro — senão uma instância com erro
      // persistente (chip caído, evolution_url ruim) ficaria travada no topo
      // do cursor pra sempre, impedindo a rotação alcançar as demais.
      await supabase.from('whatsapp_instances').update({ groups_synced_at: new Date().toISOString() }).eq('id', inst.id)
    }
  }

  const totalSynced = results.reduce((sum, r) => sum + r.synced, 0)
  const totalRemoved = results.reduce((sum, r) => sum + r.removed, 0)
  console.log(`[run-whatsapp-groups-sync] processadas ${results.length} instância(s), synced=${totalSynced} removed=${totalRemoved}`)

  return new Response(
    JSON.stringify({ processed: results.length, total_synced: totalSynced, total_removed: totalRemoved, results }),
    { headers: { ...CORS, 'Content-Type': 'application/json' } },
  )
})
