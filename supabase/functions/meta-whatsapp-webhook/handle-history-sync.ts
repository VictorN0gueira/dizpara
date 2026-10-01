// history: sincronização de histórico de mensagem (coexistência, Bloco D,
// Task 6). Chega de forma ASSÍNCRONA em 3 fases (0: dia 0-1; 1: dia 1-90;
// 2: dia 90-180), potencialmente em múltiplos chunks por fase
// (chunk_order/progress). Dois formatos de payload coexistem na API real da
// Meta -- tratamos os dois: achatado (value.messages[], igual ao shape de
// `messages` normal) e aninhado (value.history[].threads[].messages[], onde
// cada `thread.id` é o telefone do contato). Mídia de histórico NUNCA é
// baixável (só metadados chegam) -- grava um placeholder de texto, nunca
// tenta buscar o binário. `sent_at` é SEMPRE o timestamp ORIGINAL da
// mensagem (retroativo) -- nunca `now()` (o histórico pode ter meses/dias de
// idade; usar `now()` bagunçaria a ordenação cronológica da conversa no
// CRM). Mesmo algoritmo de findLead do roteamento principal (candidatos
// DDI/9º dígito) pra casar o telefone do contato com um lead -- mensagem
// sem lead correspondente é descartada silenciosamente (DizPara é CRM de
// prospecção, não inbox, decisão já tomada no macro plano).
//
// CONFIRMADO AO VIVO EM 2026-09-30 (instância meta-1303584199506876, org
// DizPara Admin): o formato aninhado real da Meta traz phase/chunk_order/
// progress dentro de `history[].metadata`, NÃO direto no bloco -- a suposição
// anterior (direto no bloco, nunca confirmada ao vivo) fazia a atualização de
// progresso nunca rodar contra o payload real (`block?.phase` sempre
// `undefined`), travando a UI em "Sincronizando... 0%" pra sempre mesmo com
// as mensagens sendo gravadas com sucesso (bug reaberto, 2ª instância da
// mesma classe já corrigida em 2026-09-25 -- ver CLAUDE.md). O formato
// achatado (`value.messages[]`) e a posição exata de `errors` (block-level
// vs. aninhado em metadata) continuam sem confirmação ao vivo -- todo acesso
// a campo segue defensivo (optional chaining), e o payload cru segue logado
// a cada execução.

interface HistoryMessage {
  id?: string
  from?: string
  to?: string
  timestamp?: string
  text?: { body?: string }
  type?: string
  history_context?: { from_me?: boolean }
}

interface HistoryThread {
  id?: string // telefone do contato (formato aninhado)
  messages?: HistoryMessage[]
}

interface HistoryBlockMetadata {
  phase?: number
  chunk_order?: number
  progress?: number
}

interface HistoryBlock {
  threads?: HistoryThread[]
  metadata?: HistoryBlockMetadata
  // Fallbacks defensivos -- caso a Meta também entregue algum variant com
  // esses campos direto no bloco (nunca visto, mas a leitura de metadata
  // acima tem prioridade por ser a única confirmada ao vivo).
  phase?: number
  chunk_order?: number
  progress?: number
  errors?: unknown[]
}

interface HistoryValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string }
  messages?: HistoryMessage[]
  history?: HistoryBlock[]
}

// `value` chega tipado como `Record<string, unknown>` (mesmo padrão de
// handleMessageEcho/handleContactSync) -- cast interno pra HistoryValue,
// nunca no call site, evita acoplar o tipo interno deste módulo ao tipo de
// index.ts.
export async function handleHistorySync(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  instanceId: string,
  orgId: string,
  rawValue: Record<string, unknown> | undefined,
): Promise<void> {
  // Log do payload cru -- ver "INCERTEZA REAL" acima. Sem stateful tracking
  // de "primeira execução" (mesmo motivo de handle-echo.ts); volume esperado
  // é baixo (só orgs em modo coexistência, e cada sync de histórico só roda
  // uma vez por número dentro de 24h).
  console.log('[handle-history-sync] history recebido:', JSON.stringify(rawValue ?? null).slice(0, 2000))

  const value = rawValue as HistoryValue | undefined
  const businessPhone = value?.metadata?.display_phone_number

  // Formato aninhado: value.history[].threads[].messages[]. Cada bloco
  // também carrega o progresso da fase (phase/chunk_order/progress) e,
  // quando a Meta reporta falha do lado dela, `errors`.
  for (const block of value?.history ?? []) {
    // metadata.* é a leitura PRIMÁRIA (confirmada ao vivo) -- os campos soltos
    // no bloco são só fallback defensivo, nunca confirmados.
    const phase = block?.metadata?.phase ?? block?.phase
    const chunkOrder = block?.metadata?.chunk_order ?? block?.chunk_order
    const progressValue = block?.metadata?.progress ?? block?.progress

    if (block?.errors && block.errors.length > 0) {
      console.error('[handle-history-sync] Meta reportou erro no sync de histórico:', JSON.stringify(block.errors).slice(0, 500))
      const { error } = await supabase.from('whatsapp_history_sync_log')
        .update({ status: 'failed', error_message: JSON.stringify(block.errors).slice(0, 500) })
        .eq('instance_id', instanceId).eq('sync_type', 'history').eq('phase', phase ?? 0)
      if (error) console.error('[handle-history-sync] falha ao marcar sync como failed:', error.message)
      // Bloco com erro não traz threads/mensagens úteis -- não tenta
      // processar o resto dele, mas os DEMAIS blocos do array continuam
      // sendo processados normalmente (um erro isolado numa fase não
      // deveria descartar as outras).
      continue
    }

    for (const thread of block?.threads ?? []) {
      const contactPhone = thread?.id
      if (!contactPhone) continue
      for (const msg of thread?.messages ?? []) {
        await persistHistoryMessage(supabase, instanceId, orgId, contactPhone, businessPhone, msg)
      }
    }

    if (phase !== undefined) {
      const progress = progressValue ?? 0
      const completed = progress >= 100
      const { error } = await supabase.from('whatsapp_history_sync_log').upsert({
        instance_id: instanceId,
        org_id: orgId,
        sync_type: 'history',
        phase,
        status: completed ? 'completed' : 'in_progress',
        progress,
        chunk_order: chunkOrder ?? null,
        completed_at: completed ? new Date().toISOString() : null,
      }, { onConflict: 'instance_id,sync_type,phase' })
      // onConflict casa com o índice único (instance_id, sync_type, phase) da
      // migration 523 -- reprocessar o mesmo chunk/fase apenas sobrescreve o
      // progresso (idempotente), nunca duplica linha.
      if (error) console.error('[handle-history-sync] falha ao atualizar progresso do sync:', error.message)
    }
  }

  // Formato achatado: value.messages[] -- usado quando a Meta não agrupa por
  // fase/thread (mesmo shape de `messages` normal). Sem bloco de fase aqui,
  // a Meta nunca confirmou como esse formato reflete múltiplas entregas
  // (payload real nunca visto ao vivo neste projeto -- ver cabeçalho do
  // arquivo) -- tratamos QUALQUER entrega neste formato como o sync inteiro
  // concluído: alternativa seria deixar a barra de progresso travada em 0%
  // pra sempre (bug real confirmado ao vivo em 2026-09-25, mesma classe do
  // fix de smb_app_state_sync em handle-contact-sync.ts).
  const isFlatFormat = value?.messages !== undefined
  for (const msg of value?.messages ?? []) {
    const contactPhone = msg?.history_context?.from_me ? msg?.to : msg?.from
    if (!contactPhone) continue
    await persistHistoryMessage(supabase, instanceId, orgId, contactPhone, businessPhone, msg)
  }
  if (isFlatFormat) {
    const { error } = await supabase.from('whatsapp_history_sync_log')
      .update({ status: 'completed', progress: 100, completed_at: new Date().toISOString() })
      .eq('instance_id', instanceId).eq('sync_type', 'history').eq('phase', 0)
    if (error) console.error('[handle-history-sync] falha ao marcar sync de historico (formato achatado) como concluido:', error.message)
  }
}

// Grava UMA mensagem de histórico já resolvida pra um contactPhone --
// compartilhada pelos dois formatos (aninhado via thread.id, achatado via
// from/to). Mensagem sem lead correspondente é descartada silenciosamente
// (findLead nunca cria lead -- DizPara é CRM de prospecção, não inbox).
async function persistHistoryMessage(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  instanceId: string,
  orgId: string,
  contactPhone: string,
  businessPhone: string | undefined,
  msg: HistoryMessage,
): Promise<void> {
  const wamid = msg?.id
  if (!wamid) {
    console.warn('[handle-history-sync] mensagem de histórico sem `id` reconhecível -- payload real:', JSON.stringify(msg).slice(0, 300))
    return
  }

  const lead = await findLead(supabase, contactPhone, orgId)
  if (!lead) {
    // Descartar silenciosamente é a decisão correta aqui (decisão do macro
    // plano) -- findLead já loga um warn com o motivo.
    return
  }

  // `history_context.from_me` é o sinal primário de direção. A comparação
  // com `businessPhone` (value.metadata.display_phone_number) é o fallback
  // defensivo pro caso de `from_me` vir ausente -- incerteza real de shape,
  // ver cabeçalho do arquivo.
  const direction: 'inbound' | 'outbound' =
    msg?.history_context?.from_me === true || (!!businessPhone && msg?.from === businessPhone)
      ? 'outbound'
      : 'inbound'

  // Mídia de histórico NUNCA é baixável (só metadados chegam no payload) --
  // grava só um placeholder, nunca tenta chamar fetchBinaryWithBearer ou
  // qualquer outro caminho de download.
  const isMedia = !!msg?.type && msg.type !== 'text'
  const body = isMedia
    ? `[${msg.type} do histórico -- mídia não disponível]`
    : (msg?.text?.body ?? '')

  // sent_at é SEMPRE o timestamp ORIGINAL da mensagem (retroativo) -- nunca
  // now(). O fallback pra `new Date()` é só o caso defensivo (nunca esperado
  // de verdade em produção) de a Meta mandar uma mensagem de histórico sem
  // `timestamp`; sem esse fallback o insert falharia inteiro contra a coluna
  // NOT NULL de whatsapp_messages.sent_at.
  const sentAt = msg?.timestamp ? new Date(Number(msg.timestamp) * 1000).toISOString() : new Date().toISOString()

  const { error } = await supabase.from('whatsapp_messages').insert({
    org_id: orgId,
    instance_id: instanceId,
    lead_id: lead.id,
    phone: contactPhone,
    direction,
    body,
    external_id: wamid,
    status: 'delivered', // histórico já é conversa passada, sempre "entregue"
    sent_at: sentAt,
  })

  // unique violation em (org_id, external_id) -- índice
  // whatsapp_messages_org_external_id_uniq (migration 073) -- reentrega de
  // webhook/reprocessamento do mesmo chunk, esperado e inofensivo, nunca
  // logar como erro fatal.
  if (error && !String(error.message ?? '').includes('duplicate key')) {
    console.error('[handle-history-sync] falha ao gravar mensagem de histórico:', error.message)
  }
}

// findLead copiada EXATAMENTE de meta-whatsapp-webhook/index.ts:656-689
// (Edge Functions self-hosted não importam entre si -- mesmo padrão de
// proveniência já documentado em handle-echo.ts/handle-contact-sync.ts, e
// mesmo algoritmo de candidatos DDI/9º dígito usado por todo o resto do
// canal Meta).
async function findLead(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  phone: string,
  orgId: string,
): Promise<{ id: string; unsubscribed_whatsapp: boolean } | null> {
  const digits = phone.replace(/\D/g, '')
  const withoutDDI = digits.length >= 12 && digits.startsWith('55') ? digits.slice(2) : digits
  const ddd = withoutDDI.slice(0, 2)
  const subscriber = withoutDDI.slice(2)
  const candidates = new Set<string>([digits, withoutDDI])
  if (subscriber.length === 9 && subscriber.startsWith('9')) {
    const without9 = subscriber.slice(1)
    candidates.add(`55${ddd}${without9}`)
    candidates.add(`${ddd}${without9}`)
  } else if (subscriber.length === 8) {
    const with9 = `9${subscriber}`
    candidates.add(`55${ddd}${with9}`)
    candidates.add(`${ddd}${with9}`)
  }
  const { data } = await supabase
    .from('leads')
    .select('id, unsubscribed_whatsapp')
    .eq('org_id', orgId)
    .in('phone_digits', Array.from(candidates))
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!data) {
    console.warn(`[handle-history-sync] findLead: nenhum lead encontrado para org=${orgId} (número não cadastrado ou formato não coberto)`)
    return null
  }
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}
