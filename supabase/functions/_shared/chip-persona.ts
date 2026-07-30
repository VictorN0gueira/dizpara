// Personalidade persistente por chip — Fase 6.3 do plano Anti-ban v3.
//
// Hoje todo chip da plataforma compartilha exatamente os mesmos delays base,
// o mesmo limiar de descanso (20-30 sorteado por CAMPANHA, não por chip) e a
// mesma velocidade de digitação (55ms/char fixo). O jitter que já existe é
// POR MENSAGEM — a distribuição estatística de comportamento entre chips
// diferentes é idêntica. Um paper peer-reviewed (WWW 2022, ver plano) mostra
// que a detecção de fazenda de automação é por METADADOS comportamentais: o
// que denuncia não é N conexões de um IP, é N contas com a MESMA distribuição.
//
// `chipPersona(instanceId)` deriva, por hash determinístico (mesma técnica
// FNV-1a de cap-jitter.ts), uma "personalidade" fixa por chip — sem
// persistir nada em banco, sem depender de data (ao contrário de
// jitterDailyCap, que varia por dia; a persona de um chip não muda). Nota de
// honestidade do próprio plano (Fase 6.6): isto é "barato, sem evidência
// direta de eficácia — mas faça mesmo assim", não o paliativo principal.
// Invariante: nada aqui pode mudar o VOLUME diário de um chip — só o RITMO
// dentro do envelope que as Fases 1-5 já definem.

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function unitFrom(seed: string): number {
  return fnv1aHash(seed) / 0xffffffff // [0, 1]
}

export interface ChipPersona {
  /** Multiplicador de cadência de envio — [0.85, 1.15]. Aplicado ao delay base já configurado. */
  cadenceMultiplier: number
  /** Limiar de descanso deste chip — [18, 32] envios, no lugar do range genérico 20-30. */
  restThreshold: number
  /** Velocidade de "digitação" deste chip — [45, 65] ms/caractere, no lugar do fixo 55. */
  typingMsPerChar: number
}

export function chipPersona(instanceId: string): ChipPersona {
  const cadenceMultiplier = 0.85 + unitFrom(`persona:cadence:${instanceId}`) * 0.3
  const restThreshold = 18 + Math.floor(unitFrom(`persona:rest:${instanceId}`) * 15)
  const typingMsPerChar = Math.round(45 + unitFrom(`persona:typing:${instanceId}`) * 20)
  return { cadenceMultiplier, restThreshold, typingMsPerChar }
}
