// Extraído de index.ts pro mesmo motivo de account-update.ts/
// template-status-update.ts (Deno.serve no escopo do módulo exige
// --allow-net num teste que importe index.ts diretamente) -- ver comentário
// completo no topo de account-update.ts.
//
// Achado 1 (auditoria de robustez, 2026-09-23): MAX_CHANGES_PER_REQUEST
// (index.ts) limita quantos `entries[].changes[]` são processados por
// requisição, mas nada limitava o tamanho de `value.messages[]`/
// `value.statuses[]` DENTRO de um único change -- um change conta como 1
// única unidade contra o teto de 200, mas dentro do limite de
// MAX_BODY_BYTES um único `value.statuses[]` poderia ter milhares de
// objetos mínimos, cada um disparando até 2 idas ao banco em
// handleStatuses (`value.messages[]` é pior: pode disparar chamada de
// IA/trigger-processor por item). Mesma filosofia defensiva de
// MAX_CHANGES_PER_REQUEST: itens além do teto são ignorados e logados,
// nunca derrubam o request inteiro.
export const MAX_ITEMS_PER_CHANGE = 80

export interface CapItemsResult {
  messages: unknown[]
  statuses: unknown[]
  droppedCount: number
}

// Orçamento COMBINADO (messages.length + statuses.length), não um teto
// independente por lista -- um change patológico com metade messages/
// metade statuses já bate o mesmo custo total de infraestrutura que um só
// tipo no teto inteiro. messages[] recebe prioridade no orçamento (é o
// caminho mais caro: pode disparar IA/trigger-processor por item, contra
// só 1-2 UPDATEs de handleStatuses por item), então statuses[] é cortado
// primeiro quando os dois juntos excedem o teto.
export function capItemsPerChange(
  messages: unknown[] | undefined,
  statuses: unknown[] | undefined,
  maxItems: number = MAX_ITEMS_PER_CHANGE,
): CapItemsResult {
  const msgs = messages ?? []
  const sts = statuses ?? []
  const total = msgs.length + sts.length
  if (total <= maxItems) {
    return { messages: msgs, statuses: sts, droppedCount: 0 }
  }
  const cappedMessages = msgs.slice(0, maxItems)
  const remaining = Math.max(0, maxItems - cappedMessages.length)
  const cappedStatuses = sts.slice(0, remaining)
  return {
    messages: cappedMessages,
    statuses: cappedStatuses,
    droppedCount: total - (cappedMessages.length + cappedStatuses.length),
  }
}
