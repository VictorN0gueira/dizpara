import { getMediaAviso } from './mediaAviso'
import type { FlowNodeLog } from './types'

/** Destaque do "testar nó" quando o anexo seria descartado no envio real. Sem aviso, não renderiza nada. */
export function MediaAvisoBanner({ node }: { node: FlowNodeLog }) {
  const aviso = getMediaAviso(node)
  if (!aviso) return null
  return (
    <p
      role="status"
      className="text-[11px] leading-relaxed rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 px-2.5 py-1.5"
    >
      {aviso}
    </p>
  )
}
