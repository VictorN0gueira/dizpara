// Tabela de margem por cliente (receita − taxa Stripe − custo Places − custo
// IA) no período — consome admin_org_margin (migration 497, Tarefa 2 do
// plano superadmin-financeiro). Ordenável por coluna, pior margem primeiro
// por padrão pra chamar atenção pra clientes deficitários.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { CircleNotch, CaretUp, CaretDown } from '@phosphor-icons/react'

interface MarginRow {
  org_id: string | null
  org_name: string
  revenue_brl_cents: number
  fee_brl_cents: number
  places_cost_brl_cents: number
  ai_cost_brl_cents: number
  margin_brl_cents: number
  margin_pct: number
  total_count: number
}

type SortKey = 'org_name' | 'revenue_brl_cents' | 'margin_brl_cents' | 'margin_pct'

const PAGE_SIZE = 50

export function MarginTable({ from, to }: { from: string; to: string }) {
  const [sortKey, setSortKey] = useState<SortKey>('margin_brl_cents')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc') // pior margem primeiro por padrão
  const [limit, setLimit] = useState(PAGE_SIZE)

  // Reseta a paginação sempre que o período muda -- senão "carregar mais" de
  // um período anterior ficaria acumulado indevidamente num período novo
  // (mesmo padrão de AdminAudit/AdminBlog).
  useEffect(() => { setLimit(PAGE_SIZE) }, [from, to])

  const { data, isLoading, isFetching, error } = useQuery<MarginRow[]>({
    queryKey: ['admin-org-margin', from, to, limit],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_org_margin' as never, { p_from: from, p_to: to, p_limit: limit, p_offset: 0 } as never)
      if (error) throw error
      return (data ?? []) as MarginRow[]
    },
    // Mantém os dados anteriores visíveis durante o refetch do "carregar
    // mais" -- sem isso, o limit crescente mudaria a queryKey e isLoading
    // voltaria a true, escondendo a tabela inteira atrás do spinner de
    // carregamento inicial em vez de só desabilitar o botão.
    placeholderData: prev => prev,
  })

  if (isLoading) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
  // Erro checado antes do estado vazio -- sem isso uma falha na RPC caía no
  // mesmo "Sem faturas pagas...", indistinguível de vazio genuíno (achado
  // real na revisão de qualidade da Tarefa 13, 2026-09-16).
  if (error) return <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar margem por cliente: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
  if (!data || data.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">Sem faturas pagas no período — rode a carga histórica.</p>

  // total_count vem replicado em toda linha pela RPC (admin_org_margin) --
  // dá pra saber se ainda tem mais registro pra carregar sem outra query.
  const totalCount = data[0]?.total_count ?? 0
  const hasMore = data.length < totalCount

  const sorted = [...data].sort((a, b) => {
    const va = a[sortKey], vb = b[sortKey]
    const cmp = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number)
    return sortDir === 'asc' ? cmp : -cmp
  })

  function toggleSort(key: SortKey) {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(key); setSortDir('asc') }
  }

  const columns: { key: SortKey; label: string }[] = [
    { key: 'org_name', label: 'Organização' },
    { key: 'revenue_brl_cents', label: 'Receita' },
    { key: 'margin_brl_cents', label: 'Margem' },
    { key: 'margin_pct', label: 'Margem %' },
  ]

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left">
            {columns.map((c) => (
              <th key={c.key} className="px-4 py-2 font-semibold text-muted-foreground cursor-pointer select-none" onClick={() => toggleSort(c.key)}>
                <span className="inline-flex items-center gap-1">
                  {c.label}
                  {sortKey === c.key && (sortDir === 'asc' ? <CaretUp size={11} /> : <CaretDown size={11} />)}
                </span>
              </th>
            ))}
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">Places</th>
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">IA</th>
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">Taxa Stripe</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sorted.map((r, i) => (
            // org_id pode ser null (org já excluída) -- usa o índice como
            // desempate pra não colidir a key entre múltiplas linhas "excluída".
            <tr key={r.org_id ?? `excluida-${i}`} className={r.margin_brl_cents < 0 ? 'bg-red-500/5' : undefined}>
              <td className="px-4 py-2.5 font-medium">{r.org_name}</td>
              <td className="px-4 py-2.5 font-mono">{formatBRL(r.revenue_brl_cents)}</td>
              <td className={`px-4 py-2.5 font-mono font-semibold ${r.margin_brl_cents < 0 ? 'text-red-500' : ''}`}>{formatBRL(r.margin_brl_cents)}</td>
              <td className={`px-4 py-2.5 font-mono ${r.margin_pct < 0 ? 'text-red-500' : 'text-muted-foreground'}`}>{r.margin_pct.toFixed(1)}%</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.places_cost_brl_cents)}</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.ai_cost_brl_cents)}</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.fee_brl_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hasMore && (
        <div className="px-6 py-4 border-t flex items-center justify-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setLimit(l => l + PAGE_SIZE)}
            disabled={isFetching}
          >
            {isFetching ? <CircleNotch size={13} className="animate-spin" /> : null}
            Carregar {PAGE_SIZE} mais
          </Button>
          <span className="text-[11px] text-muted-foreground">{data.length} de {totalCount} exibidos</span>
        </div>
      )}
    </div>
  )
}
