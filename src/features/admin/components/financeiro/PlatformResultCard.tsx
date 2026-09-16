// Resultado consolidado da plataforma (receita − custo variável − taxas −
// custo fixo) + edição do custo fixo mensal — consome admin_platform_result,
// admin_set_platform_fixed_cost (migration 497, Tarefa 2 do plano
// superadmin-financeiro).
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CircleNotch, PencilSimple } from '@phosphor-icons/react'
import { toast } from 'sonner'

interface PlatformResult {
  revenue_brl_cents: number
  variable_cost_brl_cents: number
  fee_brl_cents: number
  fixed_cost_brl_cents: number
  result_brl_cents: number
  paying_orgs: number
  breakeven_customers: number | null
}

export function PlatformResultCard({ from, to }: { from: string; to: string }) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const { data, isLoading } = useQuery<PlatformResult>({
    queryKey: ['admin-platform-result', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_platform_result' as never, { p_from: from, p_to: to } as never)
      if (error) throw error
      return (data as PlatformResult[])[0]
    },
  })

  async function saveFixedCost() {
    const cents = Math.round(parseFloat(draft.replace(',', '.')) * 100)
    if (!Number.isFinite(cents) || cents < 0) {
      toast.error('Valor inválido')
      return
    }
    const { error } = await supabase.rpc('admin_set_platform_fixed_cost' as never, { p_value_cents: cents } as never)
    if (error) {
      toast.error('Erro ao salvar: ' + error.message)
      return
    }
    toast.success('Custo fixo atualizado')
    setEditing(false)
    queryClient.invalidateQueries({ queryKey: ['admin-platform-result'] })
  }

  if (isLoading || !data) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>

  const isPositive = data.result_brl_cents >= 0

  return (
    <div className="grid sm:grid-cols-2 gap-4">
      <div className="bg-card border rounded-2xl p-5 space-y-1">
        <p className="text-xs text-muted-foreground font-medium">Resultado do período</p>
        <p className={`text-2xl font-bold tracking-tight tabular-nums ${isPositive ? 'text-brand-lime' : 'text-red-500'}`}>
          {formatBRL(data.result_brl_cents)}
        </p>
        <p className="text-[11px] text-muted-foreground/70">
          Receita {formatBRL(data.revenue_brl_cents)} − custo variável {formatBRL(data.variable_cost_brl_cents)} − taxas {formatBRL(data.fee_brl_cents)} − fixo {formatBRL(data.fixed_cost_brl_cents)}
        </p>
      </div>
      <div className="bg-card border rounded-2xl p-5 space-y-1">
        <div className="flex items-center justify-between">
          <p className="text-xs text-muted-foreground font-medium">Custo fixo mensal (editável)</p>
          {!editing && (
            <button onClick={() => { setDraft((data.fixed_cost_brl_cents / 100).toFixed(2)); setEditing(true) }} className="text-muted-foreground hover:text-foreground">
              <PencilSimple size={14} />
            </button>
          )}
        </div>
        {editing ? (
          <div className="flex items-center gap-2 mt-1">
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} className="h-8 text-sm" placeholder="166.66" />
            <Button size="sm" onClick={saveFixedCost}>Salvar</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
          </div>
        ) : (
          <p className="text-2xl font-bold tracking-tight tabular-nums">{formatBRL(data.fixed_cost_brl_cents)}</p>
        )}
        <p className="text-[11px] text-muted-foreground/70">
          {data.paying_orgs} clientes pagantes hoje
          {data.breakeven_customers !== null && ` · ponto de equilíbrio: ~${data.breakeven_customers} clientes no ticket médio atual`}
        </p>
      </div>
    </div>
  )
}
