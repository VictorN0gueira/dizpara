// Card de resumo de metodo de pagamento (cartao/pix/boleto + bandeira) no
// periodo -- consome admin_payment_method_breakdown (migration 511).
// Clicavel, abre InvoiceListModal com a lista de faturas do mesmo periodo
// (mesmo padrao comportamental do bloco de Observabilidade de Envios
// Transacionais: card-clicavel-abre-modal).
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { InvoiceListModal } from './InvoiceListModal'

interface BreakdownRow {
  payment_method_type: string | null
  payment_method_brand: string | null
  invoice_count: number
  revenue_brl_cents: number
}

function methodLabel(type: string | null, brand: string | null): string {
  if (!type) return 'Desconhecido'
  const typeLabels: Record<string, string> = { card: 'Cartão', boleto: 'Boleto', pix: 'Pix' }
  const base = typeLabels[type] ?? type
  if (type === 'card' && brand) {
    return `${base} (${brand.charAt(0).toUpperCase()}${brand.slice(1)})`
  }
  return base
}

export function PaymentMethodBreakdownCard({ from, to }: { from: string; to: string }) {
  const [modalOpen, setModalOpen] = useState(false)

  const { data, isLoading, error } = useQuery<BreakdownRow[]>({
    queryKey: ['admin-payment-method-breakdown', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_payment_method_breakdown' as never, { p_from: from, p_to: to } as never)
      if (error) throw error
      return (data ?? []) as BreakdownRow[]
    },
  })

  const total = (data ?? []).reduce((sum, r) => sum + r.revenue_brl_cents, 0)

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className="bg-card border rounded-2xl p-5 w-full text-left hover:opacity-90 transition-opacity"
      >
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Método de pagamento (mês atual)</p>
        {isLoading ? (
          <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
        ) : error ? (
          <p className="text-sm text-red-500 text-center py-4">Erro ao carregar método de pagamento: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
        ) : !data || data.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">Sem faturas pagas no período.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {data.map((r) => (
              <div key={`${r.payment_method_type ?? 'null'}-${r.payment_method_brand ?? 'null'}`} className="rounded-xl border p-3">
                <p className="text-[11px] text-muted-foreground uppercase tracking-wide">{methodLabel(r.payment_method_type, r.payment_method_brand)}</p>
                <p className="text-lg font-bold">{formatBRL(r.revenue_brl_cents)}</p>
                <p className="text-xs text-muted-foreground">
                  {r.invoice_count} fatura{r.invoice_count === 1 ? '' : 's'} · {total > 0 ? ((r.revenue_brl_cents / total) * 100).toFixed(1) : '0.0'}%
                </p>
              </div>
            ))}
          </div>
        )}
      </button>
      {modalOpen && <InvoiceListModal from={from} to={to} onClose={() => setModalOpen(false)} />}
    </>
  )
}
