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

// Reduz qualquer numero (Evolution, digitos crus tipo "5581987348633", ou
// Meta, formatado tipo "+55 81 98734-8633") a uma chave comparavel: DDD +
// ultimos 8 digitos, ignorando o 9º digito opcional. Duas representações do
// MESMO numero real (com/sem 9, com/sem simbolos de formatacao) sempre
// produzem a mesma fingerprint -- é isso que permite comparar uma coluna
// Evolution (phone_number) contra uma coluna Meta (display_phone_number).
export function phoneFingerprint(raw: string): string | null {
  const digits = (raw || '').replace(/\D/g, '')
  // Precisa de pelo menos DDD (2) + 8 digitos = 10; no maximo DDI(2)+DDD(2)+9(1)+8 = 13
  if (digits.length < 10 || digits.length > 13) return null
  const last8 = digits.slice(-8)
  const prefix = digits.slice(0, digits.length - 8)
  // O 9º dígito (quando presente) é sempre o ÚLTIMO caractere do prefixo
  // (logo antes do início do número local de 8 dígitos) -- nunca faz parte
  // do DDI nem do DDD. As 4 combinações possíveis (DDI×9º dígito) resultam
  // em tamanhos totais 10/11/12/13, e o total é ÍMPAR sse o 9º dígito está
  // presente (11 = DDD+9+8, 13 = DDI+DDD+9+8) -- isso permite descartá-lo
  // sem ambiguidade antes de pegar os 2 dígitos do DDD, que de outra forma
  // ficaria deslocado em 1 posição quando o 9 está presente.
  const has9thDigit = digits.length % 2 !== 0
  const dddSource = has9thDigit ? prefix.slice(0, -1) : prefix
  const ddd = dddSource.slice(-2)
  if (ddd.length !== 2) return null
  return `${ddd}${last8}`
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
// 'connected' em outra instância — de QUALQUER organização, e independente
// de ela ser Evolution (coluna phone_number) ou Meta oficial (coluna
// display_phone_number): a comparação é feita por phoneFingerprint, não por
// igualdade exata de coluna, então uma colisão Evolution-vs-Meta também é
// pega. Se estiver, desconecta a instância NOVA na Evolution (best-effort;
// no-op inofensivo se a instância nova for Meta, que não tem esse endpoint),
// marca 'error' no banco e notifica a organização — a instância antiga, já
// legítima, nunca é tocada. Retorna isDuplicate=true quando a chamadora deve
// abortar o fluxo normal de "marcar como connected".
export async function blockIfDuplicatePhone(
  supabase: SupabaseLike,
  evoUrl: string,
  evoKey: string,
  p: { instanceId: string; instanceName: string; orgId: string; knownPhoneNumber?: string | null },
): Promise<DuplicatePhoneResult> {
  const phoneNumber = p.knownPhoneNumber ?? await fetchPhoneNumber(evoUrl, evoKey, p.instanceName)
  if (!phoneNumber) return { isDuplicate: false, phoneNumber: null }

  const targetFp = phoneFingerprint(phoneNumber)
  if (!targetFp) return { isDuplicate: false, phoneNumber }

  // Sem filtro exato de coluna no SQL (a comparação real é via fingerprint,
  // em memória, contra phone_number OU display_phone_number) -- por isso o
  // .limit() explícito abaixo: sem ele, o PostgREST aplicaria o limite
  // default de linhas (tipicamente 1000) e, se a contagem de instâncias
  // 'connected' um dia ultrapassar isso, uma duplicata real fora da
  // primeira página seria descartada SILENCIOSAMENTE (falso negativo, não
  // só lentidão). 5000 é uma folga generosa acima de qualquer contagem
  // realista hoje; se a tabela crescer a esse ponto, a solução correta é um
  // índice dedicado pro cruzamento de coluna, não aumentar este número
  // (decisão registrada, não bloqueia esta task).
  const { data: candidates } = await supabase
    .from('whatsapp_instances')
    .select('id, instance_name, phone_number, display_phone_number')
    .eq('status', 'connected')
    .neq('id', p.instanceId)
    .limit(5000)

  const duplicate = (candidates ?? []).find((c: { phone_number: string | null; display_phone_number: string | null }) =>
    phoneFingerprint(c.phone_number ?? c.display_phone_number ?? '') === targetFp,
  )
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
