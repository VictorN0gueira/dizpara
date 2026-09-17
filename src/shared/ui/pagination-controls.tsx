// Controle de paginacao por pagina numerada (◄ Pagina N de M ►), extraido do
// padrao que ja existia so no AdminRadar (unico lugar do painel admin com
// pagina numerada de verdade antes desta unificacao). Usado agora em todas
// as listas/tabelas do painel superadmin -- ver
// docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md.
import { CaretLeft, CaretRight } from '@phosphor-icons/react'

interface Props {
  page: number
  totalPages: number
  onPageChange: (page: number) => void
}

export function PaginationControls({ page, totalPages, onPageChange }: Props) {
  if (totalPages <= 1) return null
  return (
    <div className="px-3 py-3 border-t flex items-center justify-center gap-3">
      <button
        onClick={() => onPageChange(Math.max(1, page - 1))}
        disabled={page === 1}
        className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
      >
        <CaretLeft size={14} />
      </button>
      <span className="text-[11px] text-muted-foreground">Página {page} de {totalPages}</span>
      <button
        onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        disabled={page === totalPages}
        className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
      >
        <CaretRight size={14} />
      </button>
    </div>
  )
}
