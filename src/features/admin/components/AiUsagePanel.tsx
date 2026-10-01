import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/currency'

interface PerSiteRow {
  usage_site: string
  calls: number
  cost_usd: number
}
interface PerOrgRow {
  org_id: string
  org_name: string
  calls: number
  cost_usd: number
}
interface DailyTrendRow {
  date: string
  cost_usd: number
}
interface AiUsage {
  total_cost_usd: number
  total_calls: number
  calls_unknown_price: number
  per_site: PerSiteRow[] | null
  per_org: PerOrgRow[] | null
  daily_trend: DailyTrendRow[] | null
}
// IA qualificadora por ferramentas (migration 551, RPC admin_ai_tools_usage).
interface PerToolRow {
  tool: string
  calls: number
}
interface AiToolsUsage {
  qualify_calls: number
  tool_mode_calls: number
  calls_with_tools: number
  tool_mode_cost_usd: number
  calls_with_tools_cost_usd: number
  per_tool: PerToolRow[] | null
}

const REFETCH_INTERVAL_MS = 15_000

// Rótulo amigável por usage_site — mantém a string crua como fallback pra
// nunca esconder um usage_site novo que ainda não ganhou rótulo aqui.
const USAGE_SITE_LABELS: Record<string, string> = {
  qualify_leads_manual: 'Qualificação manual de leads',
  classify_lead_responses: 'Classificação de resposta de lead',
  trigger_processor_ai_qualify: 'Qualificação automática (gatilho)',
  generate_blog_post: 'Geração de post de blog (automática)',
  generate_blog_post_manual: 'Geração de post de blog (manual, admin)',
  generate_message: 'Geração de mensagem',
  places_cache_embedding: 'Cache semântico de busca (embedding)',
  whatsapp_audio_transcription: 'Transcrição de áudio (WhatsApp)',
}

// Nomes de tool são contrato definitivo (trigger-processor/ai-tools-schema.ts)
// -- fallback pro nome cru nunca esconde uma tool nova sem rótulo.
const TOOL_LABELS: Record<string, string> = {
  mover_estagio_pipeline: 'Mover estágio',
  aplicar_tag: 'Aplicar tag',
  remover_tag: 'Remover tag',
  registrar_nota: 'Registrar nota',
  editar_lead: 'Editar lead',
}

function formatUsdSmall(usd: number): string {
  return usd.toLocaleString('pt-BR', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

function DailyCostChart({ trend }: { trend: DailyTrendRow[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const maxDailyCost = Math.max(0.0001, ...trend.map(d => d.cost_usd))
  const firstDate = trend[0]?.date
  const lastDate = trend[trend.length - 1]?.date
  const formatShortDate = (isoDate: string) =>
    new Date(`${isoDate}T00:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  const hovered = hoveredIdx !== null ? trend[hoveredIdx] : null

  return (
    <div className="bg-card border rounded-2xl p-3">
      <p className="text-xs text-muted-foreground mb-2">Custo diário (últimos 30 dias)</p>
      <div className="relative">
        {hovered && (
          <div
            className="absolute -top-1 -translate-x-1/2 -translate-y-full z-10 pointer-events-none whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1.5 text-[11px] shadow-lg"
            style={{ left: `${((hoveredIdx! + 0.5) / trend.length) * 100}%` }}
          >
            <p className="font-medium text-muted-foreground">{formatShortDate(hovered.date)}</p>
            <p className="font-bold text-foreground">{formatUsdSmall(hovered.cost_usd)}</p>
          </div>
        )}
        <div className="flex items-end gap-1 h-24">
          {trend.map((d, i) => (
            <div
              key={d.date}
              className="flex-1 max-w-[16px] mx-auto h-full flex flex-col justify-end cursor-default"
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <div
                className={`bg-fuchsia-600 dark:bg-fuchsia-500 rounded-t-sm transition-opacity ${hoveredIdx !== null && hoveredIdx !== i ? 'opacity-40' : ''}`}
                style={{ height: `${(d.cost_usd / maxDailyCost) * 100}%` }}
              />
            </div>
          ))}
        </div>
      </div>
      {firstDate && lastDate && (
        <div className="flex items-center justify-between text-[11px] text-muted-foreground/70 mt-1">
          <span>{formatShortDate(firstDate)}</span>
          <span>{formatShortDate(lastDate)}</span>
        </div>
      )}
    </div>
  )
}

function AiToolsUsageCard({ usage }: { usage: AiToolsUsage }) {
  return (
    <div className="bg-card border rounded-2xl p-3 space-y-2">
      <p className="text-xs text-muted-foreground">Qualificação automática com ferramentas (30d)</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div>
          <p className="text-[11px] text-muted-foreground">Chamadas de qualificação</p>
          <p className="text-lg font-bold tabular-nums">{usage.qualify_calls}</p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Em modo ferramentas</p>
          <p className="text-lg font-bold tabular-nums">{usage.tool_mode_calls}</p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Usaram ao menos 1 ferramenta</p>
          <p className="text-lg font-bold tabular-nums">{usage.calls_with_tools}</p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Custo das que usaram</p>
          <p className="text-lg font-bold tabular-nums">{formatBRL(usage.calls_with_tools_cost_usd)}</p>
          <p className="text-[11px] text-muted-foreground">{formatUsdSmall(usage.calls_with_tools_cost_usd)}</p>
        </div>
      </div>
      {usage.per_tool && usage.per_tool.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {usage.per_tool.map(t => (
            <span key={t.tool} className="text-[11px] px-2 py-0.5 rounded-full border bg-muted/40 tabular-nums">
              {TOOL_LABELS[t.tool] ?? t.tool}: {t.calls}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

export function AiUsagePanel() {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<AiUsage>({
    queryKey: ['admin-ai-usage'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_ai_usage' as never, { p_days: 30 } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as AiUsage
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  // Query separada de admin_ai_usage: falha aqui não derruba o painel inteiro.
  const { data: toolsUsage, isError: toolsUsageError } = useQuery<AiToolsUsage>({
    queryKey: ['admin-ai-tools-usage'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_ai_tools_usage' as never, { p_days: 30 } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as AiToolsUsage
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  useEffect(() => {
    const channel = supabase
      .channel('admin-ai-usage')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'ai_usage_log' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-ai-usage'] })
        queryClient.invalidateQueries({ queryKey: ['admin-ai-tools-usage'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [queryClient])

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar o custo de IA.
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo estimado (30d)</p>
          <p className="text-xl font-bold tabular-nums">{formatBRL(data.total_cost_usd)}</p>
          <p className="text-[11px] text-muted-foreground">{formatUsdSmall(data.total_cost_usd)}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Chamadas (30d)</p>
          <p className="text-xl font-bold tabular-nums">{data.total_calls}</p>
        </div>
        {data.calls_unknown_price > 0 && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-2xl p-3">
            <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1">
              <Warning size={12} /> {data.calls_unknown_price} sem preço mapeado
            </p>
            <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80">Custo pode estar subestimado</p>
          </div>
        )}
      </div>

      {toolsUsage && <AiToolsUsageCard usage={toolsUsage} />}
      {toolsUsageError && (
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <Warning size={12} className="text-amber-500" /> Não foi possível carregar o uso de ferramentas da IA.
        </p>
      )}

      {data.daily_trend && data.daily_trend.length > 0 && (
        <DailyCostChart trend={data.daily_trend} />
      )}

      {data.per_site && data.per_site.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Ponto de uso</th>
                <th className="py-1.5 pr-2 text-right">Chamadas</th>
                <th className="py-1.5 text-right">Custo</th>
              </tr>
            </thead>
            <tbody>
              {data.per_site.map(s => (
                <tr key={s.usage_site} className="border-b border-border/50">
                  <td className="py-1.5 pr-2">{USAGE_SITE_LABELS[s.usage_site] ?? s.usage_site}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{s.calls}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(s.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.per_org && data.per_org.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Organização</th>
                <th className="py-1.5 pr-2 text-right">Chamadas</th>
                <th className="py-1.5 text-right">Custo</th>
              </tr>
            </thead>
            <tbody>
              {data.per_org.map(o => (
                <tr key={o.org_id} className="border-b border-border/50">
                  <td className="py-1.5 pr-2 truncate max-w-[160px]">{o.org_name}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.calls}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(o.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
