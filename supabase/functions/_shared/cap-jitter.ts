// Adiciona um jitter determinístico de ±10% ao teto diário de mensagens por
// (instância, dia) — evita que o mesmo número dispare exatamente o mesmo
// volume redondo (ex: sempre 100/dia) todo santo dia, o que é um padrão
// facilmente detectável pelo algoritmo anti-spam do WhatsApp/Meta.
//
// Determinístico via hash FNV-1a de `${seedKey}:${dateBRT}`: invocações
// repetidas do cron/sender no mesmo dia sempre concordam no mesmo teto
// jitterado, sem precisar persistir nada em banco.
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function jitterDailyCap(cap: number, seedKey: string, dateBRT: string): number {
  if (!Number.isFinite(cap)) return cap
  const hash = fnv1aHash(`${seedKey}:${dateBRT}`)
  // Mapeia o hash (uint32) para uma fração em [-0.10, +0.10]
  const unit = hash / 0xffffffff // [0, 1]
  const frac = unit * 0.2 - 0.1 // [-0.10, +0.10]
  return Math.max(1, Math.round(cap * (1 + frac)))
}
