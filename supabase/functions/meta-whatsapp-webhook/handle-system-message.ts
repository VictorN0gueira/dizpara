// Mensagem `system` do tipo `user_changed_user_id` (Task 13 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.3).
//
// A Meta manda isto quando o usuário troca de número e o BSUID é regenerado.
// Só é chamado por index.ts COM `BSUID_SUPPORT` ligado -- é a ÚNICA mudança de
// comportamento do caminho atual: até aqui uma mensagem `system` virava um
// inbound normal (linha vazia em whatsapp_messages, +20 de score "respondeu" e
// disparo de automação), o que é um defeito. Desligado, nada disso muda.
//
// O que faz: acha o lead (BSUID ANTIGO primeiro, depois o telefone), liga o BSUID
// novo e marca o antigo como substituído -- tudo em `rotateBsuid`, o mesmo núcleo
// do campo `user_id_update`. O que NÃO faz: gravar mensagem, criar lead, pontuar,
// disparar automação, marcar como lida.
//
// Privacidade: o `body` carrega o NOME do usuário e os dois BSUIDs; telefone,
// BSUID, nome e wamid nunca vão para log.

import { rotateBsuid } from '../_shared/whatsapp/bsuid-rotation.ts'
import type { MetaMessage } from './extract-meta.ts'

export type SystemMessageOutcome =
  | 'identity_updated' // BSUID novo ligado ao lead
  | 'ignored'          // outro tipo de `system`, ou sem BSUID novo
  | 'duplicate'        // wamid já processado
  | 'no_lead'          // nenhum lead da org corresponde (nunca cria lead)
  | 'link_failed'      // conflito (BSUID já é de outro lead) ou erro ao gravar
  | 'error'            // falha inesperada (engolida: nunca derruba o loop de mensagens)

export interface SystemMessageContext {
  instanceId: string
  orgId: string
  wabaId?: string | null
}

export interface SystemMessageDeps {
  /** `findLead` por telefone de index.ts (mesma função do fluxo normal). */
  findLeadByPhone: (phone: string) => Promise<{ id: string } | null>
}

const HANDLED_TYPE = 'user_changed_user_id'
// BSUID tem o formato "<PAÍS>.<alfanumérico>" (pai: "US.ENT.<...>"). Serve só para
// distinguir BSUID de telefone dentro do texto livre do corpo.
const BSUID_TOKEN = /^[A-Za-z]{2}\.\S+$/
// O corpo é "User <nome> changed from <antigo> to <novo>". Só os últimos 500
// caracteres importam (a âncora é o fim) e isso limita o custo do regex.
const MAX_BODY_TAIL = 500
const CHANGE_AT_END = /changed from (\S+) to (\S+)\s*$/

/**
 * Extrai o BSUID ANTIGO do corpo da mensagem. O NOME do perfil faz parte do
 * corpo e é controlado pelo usuário, então só vale o trecho que (1) termina o
 * texto e (2) tem como destino exatamente o `user_id` novo informado pela Meta:
 * um nome forjado ("changed from US.VITIMA to ...") nunca consegue ficar depois
 * do "to <novo>" final.
 */
export function parseBsuidChange(body: string | undefined, newBsuid: string): string | null {
  if (typeof body !== 'string' || body === '') return null
  const tail = body.length > MAX_BODY_TAIL ? body.slice(-MAX_BODY_TAIL) : body
  const match = CHANGE_AT_END.exec(tail)
  if (!match) return null
  const [, previous, current] = match
  if (current !== newBsuid || !BSUID_TOKEN.test(previous)) return null
  return previous
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.filter((v): v is string => typeof v === 'string' && v !== '')))
}

export async function handleSystemMessage(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  msg: MetaMessage,
  ctx: SystemMessageContext,
  deps: SystemMessageDeps,
): Promise<SystemMessageOutcome> {
  const system = msg.system
  if (system?.type !== HANDLED_TYPE) {
    // `type` é um enum da Meta (não é dado pessoal).
    console.log(`[meta-whatsapp-webhook] mensagem system ignorada -- type=${String(system?.type ?? 'n/a').slice(0, 40)} instance=${ctx.instanceId}`)
    return 'ignored'
  }
  const newBsuid = typeof system.user_id === 'string' && system.user_id !== '' ? system.user_id : null
  if (!newBsuid) {
    console.warn(`[meta-whatsapp-webhook] system ${HANDLED_TYPE} sem user_id -- ignorada instance=${ctx.instanceId}`)
    return 'ignored'
  }

  try {
    // Mesmo dedup atômico do fluxo normal (a Meta reentrega webhooks).
    const { error: dedupErr } = await supabase.from('whatsapp_webhook_dedup').insert({ org_id: ctx.orgId, external_id: msg.id })
    if (dedupErr) return 'duplicate'

    // BSUIDs anteriores possíveis: o do corpo e o do remetente da própria mensagem.
    const outcome = await rotateBsuid(supabase, {
      orgId: ctx.orgId, wabaId: ctx.wabaId ?? null,
      newBsuid, newParentBsuid: system.parent_user_id ?? null,
      previousBsuids: uniqueStrings([parseBsuidChange(system.body, newBsuid), msg.from_user_id]),
      phones: uniqueStrings([msg.from, system.wa_id]),
      via: 'system_message',
    }, deps.findLeadByPhone)

    if (outcome === 'disabled') return 'ignored'
    if (outcome === 'no_lead') {
      console.warn(`[meta-whatsapp-webhook] system ${HANDLED_TYPE} sem lead correspondente -- nada a atualizar instance=${ctx.instanceId}`)
      return 'no_lead'
    }
    return outcome === 'identity_updated' ? 'identity_updated' : 'link_failed'
  } catch (e) {
    console.warn(`[meta-whatsapp-webhook] system ${HANDLED_TYPE} falhou -- ${e instanceof Error ? e.name : 'erro'}`)
    return 'error'
  }
}
