// Modal de detalhe do card de metodo de pagamento -- lista paginada de
// faturas do periodo (admin_invoices_list, migration 511), mesmo padrao de
// paginacao ja usado em MarginTable.tsx (RPC com p_limit/p_offset,
// total_count replicado em cada linha, nao leitura direta de tabela).
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'

const PAGE_SIZE = 50

interface InvoiceRow {
  stripe_invoice_id: string
  org_id: string | null
  org_name: string
  amount_paid_cents: number
  payment_method_type: string | null
  payment_method_brand: string | null
  paid_at: string
  total_count: number
}

// Compartilhada com PaymentMethodBreakdownCard.tsx -- mesma logica de rótulo
// em ambos, não extraída para módulo compartilhado dado o tamanho trivial
// (2 arquivos, ~10 linhas cada) — mesmo raciocínio de não-abstração
// prematura já usado noutros pontos desta sessão.
function methodLabel(type: string | null, brand: string | null): string {
  if (!type) return 'Desconhecido'
  const typeLabels: Record<string, string> = { card: 'Cartão', boleto: 'Boleto', pix: 'Pix' }
  const base = typeLabels[type] ?? type
  if (type === 'card' && brand) {
    return `${base} (${brand.charAt(0).toUpperCase()}${brand.slice(1)})`
  }
  return base
}

interface Props {
  from: string
  to: string
  onClose: () => void
}

export function InvoiceListModal({ from, to, onClose }: Props) {
  const [limit, setLimit] = useState(PAGE_SIZE)

  useEffect(() => { setLimit(PAGE_SIZE) }, [from, to])

  const { data, isLoading, isFetching, error } = useQuery<InvoiceRow[]>({
    queryKey: ['admin-invoices-list', from, to, limit],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_invoices_list' as never, { p_from: from, p_to: to, p_limit: limit, p_offset: 0 } as never)
      if (error) throw error
      return (data ?? []) as InvoiceRow[]
    },
    placeholderData: prev => prev,
  })

  const totalCount = data?.[0]?.total_count ?? 0
  const hasMore = (data?.length ?? 0) < totalCount

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Faturas pagas no período</DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : error ? (
          <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar faturas: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
        ) : !data || data.length === 0 ? (
          <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <Warning size={20} className="text-amber-500" />
            Nenhuma fatura paga no período.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 pr-2">Quando</th>
                  <th className="py-1.5 pr-2">Organização</th>
                  <th className="py-1.5 pr-2">Valor</th>
                  <th className="py-1.5">Método</th>
                </tr>
              </thead>
              <tbody>
                {data.map(inv => (
                  <tr key={inv.stripe_invoice_id} className="border-b border-border/50">
                    <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(inv.paid_at).toLocaleString('pt-BR')}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[160px]">{inv.org_name}</td>
                    <td className="py-1.5 pr-2 font-mono">{formatBRL(inv.amount_paid_cents)}</td>
                    <td className="py-1.5">{methodLabel(inv.payment_method_type, inv.payment_method_brand)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasMore && (
          <div className="flex justify-center pt-3">
            <Button variant="outline" size="sm" disabled={isFetching} onClick={() => setLimit(l => l + PAGE_SIZE)}>
              {isFetching ? <CircleNotch size={14} className="animate-spin" /> : null}
              Carregar {PAGE_SIZE} mais ({data?.length ?? 0} de {totalCount})
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
