import { useState } from 'react'

interface ReplyRateRow {
  dimension: 'categoria' | 'regiao' | 'origem'
  value: string
  contacted: number
  replied: number
  reply_rate: number
}

interface ReplyRateBySegmentProps {
  data: ReplyRateRow[] | null
  loading: boolean
}

const DIMENSION_LABELS: Record<ReplyRateRow['dimension'], string> = {
  categoria: 'Categoria',
  regiao: 'Região',
  origem: 'Origem',
}

const SOURCE_LABELS: Record<string, string> = {
  google_maps: 'Google Maps',
  csv: 'Importado CSV',
  form: 'Formulário',
  manual: 'Manual',
  rdap: 'CNPJ/RDAP',
  api: 'API',
}

function displayValue(dimension: ReplyRateRow['dimension'], value: string): string {
  return dimension === 'origem' ? (SOURCE_LABELS[value] ?? value) : value
}

// Fase 8.7 — "Onde a base responde melhor": pura agregação sobre
// whatsapp_messages (já pago, já existe) por categoria/região/origem.
// Ajuda a buscar mais do que funciona e parar de gastar cota com o que
// não converte.
export function ReplyRateBySegment({ data, loading }: ReplyRateBySegmentProps) {
  const [dimension, setDimension] = useState<ReplyRateRow['dimension']>('categoria')

  if (loading) {
    return (
      <div className="bg-card border rounded-2xl p-5">
        <div className="h-4 w-48 bg-muted rounded animate-pulse mb-1" />
        <div className="h-3 w-64 bg-muted rounded animate-pulse mb-4" />
        <div className="h-[140px] bg-muted rounded-xl animate-pulse" />
      </div>
    )
  }

  const rows = (data ?? []).filter(r => r.dimension === dimension).slice(0, 6)
  const hasAnyData = (data ?? []).length > 0

  return (
    <div className="bg-card border rounded-2xl p-5">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-1">
        <div>
          <h3 className="font-semibold text-sm">Onde a base responde melhor</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Taxa de resposta no WhatsApp por segmento (mín. 3 contatados)</p>
        </div>
        {hasAnyData && (
          <div className="flex items-center gap-1 bg-muted/50 rounded-lg p-1">
            {(['categoria', 'regiao', 'origem'] as const).map(d => (
              <button
                key={d}
                onClick={() => setDimension(d)}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                  dimension === d ? 'bg-white dark:bg-zinc-800 text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {DIMENSION_LABELS[d]}
              </button>
            ))}
          </div>
        )}
      </div>

      {!hasAnyData ? (
        <div className="h-[100px] flex items-center justify-center mt-3">
          <p className="text-xs text-muted-foreground">Sem dados suficientes de resposta de WhatsApp no período.</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="h-[100px] flex items-center justify-center mt-3">
          <p className="text-xs text-muted-foreground">Nenhum segmento com amostra suficiente nesta dimensão.</p>
        </div>
      ) : (
        <div className="space-y-2.5 mt-4">
          {rows.map(r => (
            <div key={r.value}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-xs font-medium truncate">{displayValue(r.dimension, r.value)}</span>
                <span className="text-xs text-muted-foreground flex-shrink-0 tabular-nums">
                  {r.replied}/{r.contacted} · <strong className="text-foreground">{r.reply_rate}%</strong>
                </span>
              </div>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full bg-brand-cyan"
                  style={{ width: `${Math.min(100, r.reply_rate)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
