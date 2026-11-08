import type { FlowNodeLog } from './types'

/**
 * Aviso que o motor devolve no `output` do nó, só no "testar nó", quando o anexo seria descartado no envio real
 * (flow-processor: `dryRunMediaOutput`). Texto pronto para mostrar; `null` quando não há nada a avisar.
 */
export function getMediaAviso(node: FlowNodeLog): string | null {
  const saida = node.output
  if (typeof saida !== 'object' || saida === null) return null
  const aviso = (saida as Record<string, unknown>).media_aviso
  return typeof aviso === 'string' && aviso.trim() !== '' ? aviso : null
}
