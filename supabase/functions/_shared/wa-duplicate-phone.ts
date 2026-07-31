// Achado real (pedido do usuário, 2026-07-31): existe checagem de número
// duplicado (um mesmo número não pode ficar 'connected' em duas instâncias
// ao mesmo tempo), mas ela só rodava em check-whatsapp-status (o polling da
// tela de QR). Duas outras vias que também marcam uma instância como
// 'connected' — o webhook em tempo real (whatsapp-webhook, CONNECTION_UPDATE)
// e manage-whatsapp-instance (ação connectionState) — não checavam nada.
//
// A checagem é DELIBERADAMENTE global (sem filtro de org_id): um número só
// pode estar conectado em uma instância por vez em toda a plataforma,
// inclusive entre organizações diferentes do mesmo cliente.
//
// deno-lint-ignore no-explicit-any
type SupabaseLike = any

export function extractPhoneNumber(match: Record<string, unknown> | undefined): string | null {
  if (!match) return null
  const instance = match.instance as Record<string, unknown> | undefined
  const raw =
    (instance?.owner as string | undefined) ??
    (instance?.number as string | undefined) ??
    (instance?.phoneNumber as string | undefined) ??
    (match.ownerJid as string | undefined) ??
    (match.owner as string | undefined) ??
    (match.number as string | undefined) ??
    (match.phoneNumber as string | undefined) ??
    ''
  const digits = raw.split('@')[0].replace(/\D/g, '')
  return digits || null
}

async function fetchPhoneNumber(evoUrl: string, evoKey: string, instanceName: string): Promise<string | null> {
  try {
    const res = await fetch(
      `${evoUrl}/instance/fetchInstances?instanceName=${encodeURIComponent(instanceName)}`,
      { headers: { apikey: evoKey } },
    )
    if (!res.ok) return null
    const json = await res.json().catch(() => null)
    const list = Array.isArray(json) ? json : [json]
    const match = list.find(
      (i: Record<string, unknown>) =>
        (i?.instance as Record<string, unknown> | undefined)?.instanceName === instanceName ||
        i?.instanceName === instanceName ||
        i?.name === instanceName,
    )
    return extractPhoneNumber(match)
  } catch {
    return null
  }
}

export interface DuplicatePhoneResult {
  isDuplicate: boolean
  phoneNumber: string | null
  duplicateInstanceName?: string
}

// Verifica se o número já paginado (recém conectado) desta instância está
// 'connected' em outra instância — de QUALQUER organização. Se estiver,
// desconecta a instância NOVA na Evolution (best-effort), marca 'error' no
// banco e notifica a organização — a instância antiga, já legítima, nunca é
// tocada. Retorna isDuplicate=true quando a chamadora deve abortar o fluxo
// normal de "marcar como connected".
export async function blockIfDuplicatePhone(
  supabase: SupabaseLike,
  evoUrl: string,
  evoKey: string,
  p: { instanceId: string; instanceName: string; orgId: string },
): Promise<DuplicatePhoneResult> {
  const phoneNumber = await fetchPhoneNumber(evoUrl, evoKey, p.instanceName)
  if (!phoneNumber) return { isDuplicate: false, phoneNumber: null }

  const { data: duplicate } = await supabase
    .from('whatsapp_instances')
    .select('id, instance_name')
    .eq('phone_number', phoneNumber)
    .eq('status', 'connected')
    .neq('id', p.instanceId)
    .maybeSingle()

  if (!duplicate) return { isDuplicate: false, phoneNumber }

  await fetch(`${evoUrl}/instance/logout/${encodeURIComponent(p.instanceName)}`, {
    method: 'DELETE', headers: { apikey: evoKey },
  }).catch(() => {})

  await supabase.from('whatsapp_instances').update({
    status: 'error', qr_code: null, webhook_registered: false,
  }).eq('id', p.instanceId)

  await supabase.from('notifications').insert({
    org_id: p.orgId,
    title: `WhatsApp "${p.instanceName}" não pôde ser conectado`,
    body: `O número +${phoneNumber} já está conectado em outra instância (nesta ou em outra organização da plataforma). Desconecte-o lá primeiro, ou use um número diferente aqui.`,
    type: 'error',
    link: '/connections',
    category: 'whatsapp',
  }).then(() => {}, () => {})

  return { isDuplicate: true, phoneNumber, duplicateInstanceName: duplicate.instance_name }
}
