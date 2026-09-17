// Controle de paginacao por pagina numerada (◄ Pagina N de M ►), extraido do
// padrao que ja existia so no AdminRadar (unico lugar do painel admin com
// pagina numerada de verdade antes desta unificacao). Usado agora em todas
// as listas/tabelas do painel superadmin -- ver
// docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md.
import { Dispatch, SetStateAction } from 'react'
import { CaretLeft, CaretRight } from '@phosphor-icons/react'

// Dispatch<SetStateAction<number>> (nao (page: number) => void) pra aceitar updater
// funcional -- evita stale closure sob cliques rapidos, mesma garantia que o padrao
// setPage(p => ...) do useState original tinha antes desta extracao.
interface Props {
  page: number
  totalPages: number
  onPageChange: Dispatch<SetStateAction<number>>
}

export function PaginationControls({ page, totalPages, onPageChange }: Props) {
  if (totalPages <= 1) return null
  return (
    <div className="px-3 py-3 border-t flex items-center justify-center gap-3">
      <button
        onClick={() => onPageChange(p => Math.max(1, p - 1))}
        disabled={page === 1}
        className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
      >
        <CaretLeft size={14} />
      </button>
      <span className="text-[11px] text-muted-foreground">Página {page} de {totalPages}</span>
      <button
        onClick={() => onPageChange(p => Math.min(totalPages, p + 1))}
        disabled={page === totalPages}
        className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
      >
        <CaretRight size={14} />
      </button>
    </div>
  )
}
