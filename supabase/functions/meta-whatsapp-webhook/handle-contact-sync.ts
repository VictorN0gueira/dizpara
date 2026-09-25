// smb_app_state_sync: contatos da agenda do celular sincronizados pela Meta
// (coexistência, Bloco D). state_sync[] com type='contact' e
// action='add'/'remove'. NÃO cria lead nenhum (decisão do macro plano -- o
// DizPara é CRM de prospecção, não inbox); só tenta casar o telefone contra
// um lead já existente pra registro informativo em whatsapp_synced_contacts
// (migration 523), e marca `removed_at` (nunca DELETE) quando a Meta manda
// action='remove' -- preserva o histórico de quem já esteve na agenda do
// celular em algum momento.
//
// INCERTEZA REAL (ver cabeçalho do plano do Bloco D,
// docs/superpowers/plans/2026-09-21-whatsapp-oficial-bloco-d-coexistencia.md):
// o payload exato de smb_app_state_sync NUNCA foi visto ao vivo neste
// projeto -- o shape abaixo é baseado na documentação oficial da Meta, não em
// payload real capturado. Por isso todo acesso a campo é defensivo (optional
// chaining) e o payload cru é logado a cada execução até isso ser confirmado
// ao vivo em produção (mesmo padrão de handle-echo.ts).

interface ContactStateSyncItem {
  action?: 'add' | 'remove'
  contact?: { phone_number?: string }
  type?: string
}

interface ContactSyncValue {
  state_sync?: ContactStateSyncItem[]
}

// `value` chega tipado como `Record<string, unknown>` (mesmo padrão de
// handleMessageEcho em handle-echo.ts) -- cast interno pra ContactSyncValue,
// nunca no call site, evita acoplar o tipo interno deste módulo ao tipo de
// index.ts.
export async function handleContactSync(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  instanceId: string,
  orgId: string,
  rawValue: Record<string, unknown> | undefined,
): Promise<void> {
  // Log do payload cru -- ver "INCERTEZA REAL" acima. Sem stateful tracking
  // de "primeira execução" (mesmo motivo de handle-echo.ts); volume esperado
  // é baixo (só orgs em modo coexistência, e o sync de contatos só roda uma
  // vez a cada 24h por número).
  console.log('[handle-contact-sync] smb_app_state_sync recebido:', JSON.stringify(rawValue ?? null).slice(0, 2000))

  const value = rawValue as ContactSyncValue | undefined
  const items = (value?.state_sync ?? []).filter((i) => i?.type === 'contact')
  for (const item of items) {
    const phone = item?.contact?.phone_number
    if (!phone) {
      console.warn('[handle-contact-sync] item sem contact.phone_number reconhecível -- payload real:', JSON.stringify(item).slice(0, 300))
      continue
    }

    if (item.action === 'remove') {
      const { error } = await supabase.from('whatsapp_synced_contacts')
        .update({ removed_at: new Date().toISOString() })
        .eq('instance_id', instanceId).eq('phone', phone)
      // Nunca DELETE -- removed_at preserva o histórico de que o contato já
      // esteve na agenda em algum momento (decisão do macro plano/Task 1).
      if (error) console.error('[handle-contact-sync] falha ao marcar contato removido:', error.message)
      continue
    }

    // action === 'add' (ou ausente -- tratado como add por padrão: a Meta
    // pode omitir `action` quando o caso positivo é implícito, mesma
    // tolerância de shape do resto deste handler).
    const lead = await findLead(supabase, phone, orgId)
    const { error } = await supabase.from('whatsapp_synced_contacts').upsert({
      instance_id: instanceId,
      org_id: orgId,
      phone,
      matched_lead_id: lead?.id ?? null,
      removed_at: null,
      synced_at: new Date().toISOString(),
    }, { onConflict: 'instance_id,phone' })
    // onConflict casa com o índice único (instance_id, phone) da migration
    // 523 -- reentrega/duplicata do mesmo contato apenas sobrescreve a linha
    // existente (idempotente), nunca duplica nem erra.
    if (error) console.error('[handle-contact-sync] falha ao gravar contato sincronizado:', error.message)
  }

  // smb_app_state_sync é um sync de disparo ÚNICO (não paginado como
  // `history`, que tem phase/chunk_order) -- qualquer entrega válida deste
  // webhook, mesmo com state_sync=[] (nenhum contato novo), é o sync inteiro
  // concluído. Sem isso, a linha gravada por triggerSingleSync
  // (coexistence.ts:350-360, status='in_progress' antes da chamada de rede)
  // nunca é atualizada -- a UI (CoexistenceSyncStatus.tsx) fica mostrando
  // "Sincronizando... 0%" pra sempre mesmo com sucesso total. Bug real
  // confirmado ao vivo em 2026-09-25 (ver CLAUDE.md/memória do projeto).
  const { error: logError } = await supabase.from('whatsapp_history_sync_log')
    .update({ status: 'completed', progress: 100, completed_at: new Date().toISOString() })
    .eq('instance_id', instanceId).eq('sync_type', 'smb_app_state_sync').eq('phase', 0)
  if (logError) console.error('[handle-contact-sync] falha ao marcar sync de contatos como concluído:', logError.message)
}

// findLead copiada EXATAMENTE de meta-whatsapp-webhook/index.ts:655-688
// (Edge Functions self-hosted não importam entre si -- mesmo padrão de
// proveniência já documentado em handle-echo.ts, e mesmo algoritmo de
// candidatos DDI/9º dígito usado por todo o resto do canal Meta).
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
    console.warn(`[handle-contact-sync] findLead: nenhum lead encontrado para org=${orgId} (número não cadastrado ou formato não coberto)`)
    return null
  }
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}
