// Echo de mensagem enviada pelo DONO direto do celular (coexistência,
// field='smb_message_echoes') -- Bloco D. Campos invertidos em relação a
// `messages` normal: `from` é o número do NEGÓCIO, `to` é o contato. Grava
// como outbound JÁ ENTREGUE (nunca como pendente -- um status pendente
// faria o motor de automação tentar reenviar e duplicar a mensagem, mesma
// armadilha documentada no macro plano, referência Chatwoot). Usa o MESMO
// algoritmo de findLead do roteamento principal (candidatos DDI/9º dígito)
// pra casar o telefone do contato com um lead -- uma normalização própria
// aqui criaria um contato "gêmeo" do que o inbound real (`messages`) vai
// casar depois, fragmentando o histórico da conversa em dois leads/telefones
// diferentes.
//
// INCERTEZA REAL (ver cabeçalho do plano do Bloco D,
// docs/superpowers/plans/2026-09-21-whatsapp-oficial-bloco-d-coexistencia.md):
// o payload exato de smb_message_echoes NUNCA foi visto ao vivo neste
// projeto -- o shape abaixo é baseado na documentação oficial da Meta
// (espelha `messages` normal, só com from/to invertidos), não em payload
// real capturado. Por isso todo acesso a campo é defensivo (optional
// chaining) e o payload cru é logado a cada execução até isso ser
// confirmado ao vivo em produção (permite ajuste rápido se a forma não
// bater).

import { bsuidSupportEnabled } from '../_shared/whatsapp/bsuid-flags.ts'
import { findLeadByIdentity, linkIdentities, sanitizeBsuid, type LinkParams } from '../_shared/whatsapp/lead-identity.ts'
import { stringifyForLog } from '../_shared/whatsapp/log-redact.ts'

interface EchoMessage {
  from?: string
  to?: string
  // BSUID (Meta, abril/2026): `to` pode vir omitido (usuário com username);
  // `to_user_id` vem sempre. Só lidos com BSUID_SUPPORT ligado.
  to_user_id?: string
  to_parent_user_id?: string
  id?: string
  timestamp?: string
  text?: { body?: string }
  type?: string
}

interface EchoValue {
  messages?: EchoMessage[]
}

// `value` chega tipado como `Record<string, unknown>` (mesmo padrão de
// handleAccountUpdate em account-update.ts) -- o `value` real vem de
// `MetaWebhookValue` em index.ts, cujo `messages` é `unknown[]` (compartilhado
// com o shape de `messages` normal). Cast interno pra `EchoValue`, nunca no
// call site, evita acoplar o tipo interno deste módulo ao tipo de index.ts.
export async function handleMessageEcho(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  instanceId: string,
  orgId: string,
  rawValue: Record<string, unknown> | undefined,
  // BSUID: WABA (`entry.id`) onde o par BSUID <-> lead é visto. Opcional e só usado ligado.
  wabaId?: string,
): Promise<void> {
  // Log do payload cru -- ver "INCERTEZA REAL" acima. Sem stateful tracking
  // de "primeira execução" (não há onde persistir isso barato), loga sempre;
  // volume esperado é baixo (só orgs em modo coexistência mandando mensagem
  // pelo próprio celular). `?? null` (dentro de stringifyForLog) evita
  // `.slice` num `undefined` se o webhook mandar `change.value` ausente.
  // stringifyForLog: redige BSUID/username SEMPRE (a Meta já os manda em todo webhook);
  // sem esses campos o texto é exatamente o `JSON.stringify(...).slice(...)` de sempre.
  console.log('[handle-echo] smb_message_echoes recebido:', stringifyForLog(rawValue, 2000))

  const value = rawValue as EchoValue | undefined
  const echoes = value?.messages ?? []
  const bsuidOn = bsuidSupportEnabled()
  // Vínculos a gravar DEPOIS de processar todos os echoes (orçamento total de tempo).
  const pendingLinks: LinkParams[] = []
  for (const echo of echoes) {
    const contactPhone = echo?.to
    const wamid = echo?.id
    // Identificadores VALIDADOS antes de qualquer uso (achado da revisão da Task 30): BSUID fora
    // do padrão vira `null` e nunca derruba o INSERT (CHECK da 602). Desligado: sempre null.
    const toBsuid = bsuidOn ? sanitizeBsuid(echo?.to_user_id) : null
    const toParentBsuid = bsuidOn ? sanitizeBsuid(echo?.to_parent_user_id) : null
    // Sem `to`, o contato só é identificável por `to_user_id` válido (o pai sozinho violaria o CHECK).
    if ((!contactPhone && !toBsuid) || !wamid) {
      console.warn('[handle-echo] echo sem `to`/`id` reconhecível -- payload real:', stringifyForLog(echo, 300))
      continue
    }

    // Telefone presente => caminho de HOJE (findLead por telefone, inalterado).
    // O BSUID só entra onde o echo seria descartado: sem `to`, ou com telefone
    // que não acha lead.
    const leadByPhone = contactPhone ? await findLead(supabase, contactPhone, orgId) : null
    let lead = leadByPhone
    if (!lead && (toBsuid || toParentBsuid)) {
      lead = await findLeadByIdentity(supabase, { orgId, bsuid: toBsuid, parentBsuid: toParentBsuid })
    }
    if (!lead) {
      // Echo é o PRIMEIRO evento de um contato (dono mandou msg antes do
      // lead escrever) OU é conversa pessoal sem lead correspondente --
      // findLead nunca cria lead (DizPara é CRM de prospecção, não inbox).
      // Descartar silenciosamente é a decisão correta aqui.
      continue
    }

    // Colunas de contato: objeto VAZIO (nenhuma chave nova no INSERT) com o
    // interruptor desligado ou sem BSUID válido no echo.
    const contactCols = (toBsuid || toParentBsuid)
      ? { contact_bsuid: toBsuid, contact_parent_bsuid: toParentBsuid }
      : {}

    const body = echo?.text?.body ?? (echo?.type && echo.type !== 'text' ? `[${echo.type}]` : '')

    const { error } = await supabase.from('whatsapp_messages').insert({
      org_id: orgId,
      instance_id: instanceId,
      lead_id: lead.id,
      phone: contactPhone,
      ...contactCols,
      direction: 'outbound',
      body,
      external_id: wamid,
      status: 'delivered', // já foi entregue pelo próprio WhatsApp do celular
      sent_at: echo?.timestamp ? new Date(Number(echo.timestamp) * 1000).toISOString() : new Date().toISOString(),
    })

    // unique violation em (org_id, external_id) -- índice
    // whatsapp_messages_org_external_id_uniq (migration 073) -- reentrega de
    // webhook, esperado e inofensivo, nunca logar como erro fatal.
    if (error && !String(error.message ?? '').includes('duplicate key')) {
      console.error('[handle-echo] falha ao gravar echo:', error.message)
    }

    // Vínculo oportunista: o TELEFONE achou o lead e o echo trouxe o BSUID -- captura o par
    // enquanto o telefone ainda vem. Gravado no fim, com orçamento total de tempo.
    if (leadByPhone && toBsuid) {
      pendingLinks.push({
        orgId, leadId: leadByPhone.id, wabaId: wabaId ?? null,
        bsuid: toBsuid, parentBsuid: toParentBsuid, via: 'coexistence',
      })
    }
  }
  await linkIdentities(supabase, pendingLinks)
}

// findLead copiada EXATAMENTE de meta-whatsapp-webhook/index.ts:654-687
// (Edge Functions self-hosted não importam entre si -- mesmo padrão de
// proveniência já documentado lá, e mesmo algoritmo de candidatos DDI/9º
// dígito usado por todo o resto do canal Meta).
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
    console.warn(`[handle-echo] findLead: nenhum lead encontrado para org=${orgId} (número não cadastrado ou formato não coberto)`)
    return null
  }
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}
