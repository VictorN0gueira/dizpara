import { useEffect, useState } from 'react'
import { CircleNotch, Warning, XCircle, Funnel, Check, CheckCircle } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Button } from '@/shared/ui/button'

// Contrato exato de public.platform_error_log (migration 431 + 439).
interface PlatformErrorLogRow {
  id: string
  function_name: string
  error_message: string
  error_context: Record<string, unknown> | null
  org_id: string | null
  severity: 'error' | 'warning'
  created_at: string
  resolved_at: string | null
  resolved_by: string | null
}

const FEED_LIMIT = 50

function timeAgo(iso: string): string {
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diffSec < 60) return 'agora'
  if (diffSec < 3600) return `há ${Math.floor(diffSec / 60)} min`
  if (diffSec < 86400) return `há ${Math.floor(diffSec / 3600)}h`
  return `há ${Math.floor(diffSec / 86400)}d`
}

export function ErrorFeed() {
  const [errors, setErrors] = useState<PlatformErrorLogRow[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isError, setIsError] = useState(false)
  const [severityFilter, setSeverityFilter] = useState<'all' | 'error' | 'warning'>('all')
  const [functionFilter, setFunctionFilter] = useState<string>('all')
  const [showResolved, setShowResolved] = useState(false)
  const [resolvingId, setResolvingId] = useState<string | null>(null)

  // Carga inicial — os próximos chegam via Realtime abaixo. Além disso,
  // `load()` é chamada de novo sempre que o canal reconecta (status
  // SUBSCRIBED) — sem isso, um blip de rede que derruba o WebSocket faz
  // este feed (a ferramenta que existe pra substituir o Sentry) parar de
  // atualizar silenciosamente até o admin recarregar a página manualmente,
  // já que o reconnect do supabase-js não faz backfill de eventos perdidos.
  useEffect(() => {
    let cancelled = false
    async function load() {
      setIsLoading(true)
      const { data, error } = await supabase
        .from('platform_error_log')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(FEED_LIMIT)
      if (cancelled) return
      if (error) {
        setIsError(true)
      } else {
        setErrors((data ?? []) as PlatformErrorLogRow[])
        setIsError(false)
      }
      setIsLoading(false)
    }
    load()

    const channel = supabase
      .channel('platform-error-log')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'platform_error_log' },
        (payload) => {
          setErrors(prev => [payload.new as PlatformErrorLogRow, ...prev].slice(0, FEED_LIMIT))
        },
      )
      .on(
        // Reflete ao vivo quando outro admin (em outra aba/sessão) marca um
        // erro como resolvido — sem isso, cada um só via a própria ação.
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'platform_error_log' },
        (payload) => {
          const updated = payload.new as PlatformErrorLogRow
          setErrors(prev => prev.map(e => e.id === updated.id ? updated : e))
        },
      )
      .subscribe((status) => { if (status === 'SUBSCRIBED') load() })

    return () => { cancelled = true; supabase.removeChannel(channel) }
  }, [])

  async function resolveError(id: string) {
    setResolvingId(id)
    const { data: { user } } = await supabase.auth.getUser()
    const { error } = await supabase
      .from('platform_error_log')
      .update({ resolved_at: new Date().toISOString(), resolved_by: user?.id ?? null })
      .eq('id', id)
    if (!error) {
      setErrors(prev => prev.map(e => e.id === id ? { ...e, resolved_at: new Date().toISOString(), resolved_by: user?.id ?? null } : e))
    } else {
      toast.error('Erro ao marcar como resolvido: ' + error.message)
    }
    setResolvingId(null)
  }

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar o feed de erros.
      </div>
    )
  }

  const functionOptions = [...new Set(errors.map(e => e.function_name))].sort()
  const filtered = errors.filter(e =>
    (severityFilter === 'all' || e.severity === severityFilter) &&
    (functionFilter === 'all' || e.function_name === functionFilter) &&
    (showResolved || e.resolved_at === null),
  )
  const resolvedCount = errors.filter(e => e.resolved_at !== null).length

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Funnel size={14} className="text-muted-foreground flex-shrink-0" />
        <CustomSelect
          value={severityFilter}
          onValueChange={v => setSeverityFilter(v as 'all' | 'error' | 'warning')}
          options={[
            { value: 'all', label: 'Todas as severidades' },
            { value: 'error', label: 'Erro' },
            { value: 'warning', label: 'Aviso' },
          ]}
          size="sm"
          className="w-44"
        />
        <CustomSelect
          value={functionFilter}
          onValueChange={setFunctionFilter}
          options={[
            { value: 'all', label: 'Todas as functions' },
            ...functionOptions.map(f => ({ value: f, label: f })),
          ]}
          size="sm"
          className="w-52"
        />
        <Button
          variant={showResolved ? 'secondary' : 'ghost'}
          size="sm"
          className="gap-1.5 text-xs"
          onClick={() => setShowResolved(v => !v)}
        >
          <CheckCircle size={14} />
          {showResolved ? 'Ocultar resolvidos' : `Mostrar resolvidos${resolvedCount > 0 ? ` (${resolvedCount})` : ''}`}
        </Button>
      </div>

      {filtered.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted-foreground">
          {errors.length === 0 ? 'Nenhum erro registrado.' : 'Nenhum erro com estes filtros.'}
        </div>
      ) : (
        <div className="divide-y border rounded-2xl overflow-hidden bg-card">
          {filtered.map(err => (
            <div key={err.id} className={`px-4 py-3 flex items-start gap-3 ${err.resolved_at ? 'opacity-50' : ''}`}>
              {err.resolved_at ? (
                <CheckCircle size={16} weight="fill" className="text-green-500 flex-shrink-0 mt-0.5" />
              ) : err.severity === 'error' ? (
                <XCircle size={16} weight="fill" className="text-red-500 flex-shrink-0 mt-0.5" />
              ) : (
                <Warning size={16} weight="fill" className="text-amber-500 flex-shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs font-semibold">{err.function_name}</span>
                  {err.org_id && <span className="text-[10px] text-muted-foreground">org: {err.org_id.slice(0, 8)}</span>}
                </div>
                <p className="text-sm break-words">{err.error_message}</p>
              </div>
              <span className="text-[11px] text-muted-foreground flex-shrink-0 whitespace-nowrap">{timeAgo(err.created_at)}</span>
              {!err.resolved_at && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 flex-shrink-0"
                  disabled={resolvingId === err.id}
                  onClick={() => resolveError(err.id)}
                  aria-label="Marcar como resolvido"
                  title="Marcar como resolvido"
                >
                  <Check size={14} />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
