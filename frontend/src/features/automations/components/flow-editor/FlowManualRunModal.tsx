import { useState, useEffect, useRef, useMemo } from 'react'
import { toast } from 'sonner'
import { MagnifyingGlass, X, Play, Users, User, Warning, CheckCircle } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { buildOrIlikeTerm } from '@/shared/lib/postgrestEscape'
import type { FlowAutomation, FlowNodeLog } from './types'
import { validateFlow } from './validateFlow'

type Lead = {
  id: string
  name: string
  email: string | null
  phone: string | null
}

type Mode = 'specific' | 'all'

type Props = {
  flow: FlowAutomation
  orgId: string
  onClose: () => void
  onRunComplete?: (nodesLog: FlowNodeLog[]) => void
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

export function FlowManualRunModal({ flow, orgId, onClose, onRunComplete }: Props) {
  const [mode, setMode] = useState<Mode>('specific')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Lead[]>([])
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null)
  const [isSearching, setIsSearching] = useState(false)
  const [isRunning, setIsRunning] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const runningRef = useRef(false)
  const abortControllerRef = useRef<AbortController | null>(null)

  const validationIssues = useMemo(
    () => validateFlow(flow.nodes, flow.edges),
    [flow.nodes, flow.edges],
  )
  const isFlowValid = validationIssues.length === 0

  useEffect(() => {
    if (mode !== 'specific' || query.trim().length < 2) {
      setResults([])
      return
    }

    if (debounceRef.current) clearTimeout(debounceRef.current)

    debounceRef.current = setTimeout(async () => {
      setIsSearching(true)
      const q = buildOrIlikeTerm(query.trim())
      const { data, error } = await supabase
        .from('leads')
        .select('id, name, email, phone')
        .or(`name.ilike.${q},email.ilike.${q},phone.ilike.${q}`)
        .eq('org_id', orgId)
        // Oportunidades do Radar pendentes/recusadas não são leads de verdade —
        // rodar um fluxo manual pode disparar envio real, nunca deveria alcançar
        // um negócio ainda não revisado/aceito.
        .or('radar_status.is.null,radar_status.eq.aceito')
        .limit(8)

      if (!error && data) setResults(data as Lead[])
      setIsSearching(false)
    }, 300)

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [query, mode, orgId])

  async function handleRun() {
    if (mode === 'specific' && !selectedLead) return
    if (runningRef.current) return
    runningRef.current = true
    setIsRunning(true)
    // Fase 4b da mega-auditoria (MÉDIO): sem timeout/cancelamento, um
    // flow-processor travado (fila cheia, provedor externo lento) prendia o
    // usuário indefinidamente em "Executando…" — o X de fechar ficava
    // desabilitado durante isRunning e não havia outra saída além de
    // recarregar a página inteira.
    const controller = new AbortController()
    abortControllerRef.current = controller
    const timeoutId = setTimeout(() => controller.abort(), 60_000)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      const res = await fetch(`${SUPABASE_URL}/functions/v1/flow-processor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          flow_id: flow.id,
          triggered_by: 'manual',
          lead_id: selectedLead?.id,
          batch: !selectedLead,
        }),
        signal: controller.signal,
      })

      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        let errMsg = 'Erro ao executar fluxo'
        try {
          const json = JSON.parse(errBody)
          if (json.error) errMsg = json.error
        } catch { /* use default */ }
        throw new Error(errMsg)
      }

      if (onRunComplete && mode === 'specific' && selectedLead) {
        let run = null
        for (let attempt = 0; attempt < 3 && !run; attempt++) {
          if (attempt > 0) await new Promise<void>(resolve => setTimeout(resolve, 700))
          const { data } = await supabase
            .from('flow_automation_runs')
            .select('nodes_log')
            .eq('flow_id', flow.id)
            .eq('lead_id', selectedLead.id)
            .eq('org_id', orgId)
            .order('started_at', { ascending: false })
            .limit(1)
            .single()
          run = data
        }

        if (run?.nodes_log && Array.isArray(run.nodes_log)) {
          onRunComplete(run.nodes_log as unknown as FlowNodeLog[])
        }
      }

      toast.success('Fluxo executado com sucesso!')
      onClose()
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        toast.error('Tempo esgotado ou execução cancelada.')
      } else {
        const msg = err instanceof Error ? err.message : 'Erro desconhecido'
        toast.error(msg)
      }
    } finally {
      clearTimeout(timeoutId)
      abortControllerRef.current = null
      setIsRunning(false)
      runningRef.current = false
    }
  }

  function handleClose() {
    if (isRunning) abortControllerRef.current?.abort()
    onClose()
  }

  const canRun = isFlowValid && (mode === 'all' || (mode === 'specific' && selectedLead !== null))

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
      <div className="bg-card rounded-2xl shadow-2xl max-w-md w-full p-6">
        {/* Header */}
        <div className="flex items-start justify-between mb-1">
          <h2 className="text-lg font-semibold text-foreground">Executar Fluxo</h2>
          <button
            onClick={handleClose}
            title={isRunning ? 'Cancelar execução e fechar' : undefined}
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <X size={18} />
          </button>
        </div>
        <p className="text-sm text-muted-foreground mb-5 truncate">{flow.name}</p>

        {/* Mode selector */}
        <div className="space-y-3 mb-5">
          <button
            type="button"
            onClick={() => setMode('specific')}
            className={`w-full flex items-center gap-3 p-3 rounded-xl border-2 text-left transition-colors ${
              mode === 'specific'
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30'
                : 'border-border hover:border-muted-foreground/30'
            }`}
          >
            <div
              className={`flex-shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                mode === 'specific' ? 'border-blue-500' : 'border-muted-foreground/40'
              }`}
            >
              {mode === 'specific' && (
                <div className="w-2 h-2 rounded-full bg-blue-500" />
              )}
            </div>
            <User size={16} className="text-muted-foreground flex-shrink-0" />
            <span className="text-sm font-medium text-foreground">Lead específico</span>
          </button>

          <button
            type="button"
            onClick={() => { setMode('all'); setSelectedLead(null); setQuery('') }}
            className={`w-full flex items-center gap-3 p-3 rounded-xl border-2 text-left transition-colors ${
              mode === 'all'
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30'
                : 'border-border hover:border-muted-foreground/30'
            }`}
          >
            <div
              className={`flex-shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                mode === 'all' ? 'border-blue-500' : 'border-muted-foreground/40'
              }`}
            >
              {mode === 'all' && (
                <div className="w-2 h-2 rounded-full bg-blue-500" />
              )}
            </div>
            <Users size={16} className="text-muted-foreground flex-shrink-0" />
            <span className="text-sm font-medium text-foreground">Todos os leads</span>
          </button>
        </div>

        {/* Specific lead search */}
        {mode === 'specific' && (
          <div className="mb-5">
            {selectedLead ? (
              <div className="flex items-center justify-between p-3 bg-blue-50 border border-blue-200 dark:bg-blue-950/30 dark:border-blue-800 rounded-xl">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{selectedLead.name}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {selectedLead.email ?? selectedLead.phone ?? '—'}
                  </p>
                </div>
                <button
                  onClick={() => { setSelectedLead(null); setQuery('') }}
                  className="p-1 ml-2 text-muted-foreground hover:text-foreground flex-shrink-0"
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <div className="relative">
                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none">
                  <MagnifyingGlass size={15} />
                </div>
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar por nome, e-mail ou telefone…"
                  className="w-full pl-9 pr-4 py-2.5 text-sm border border-input bg-background rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {isSearching && (
                  <div className="absolute right-3 top-1/2 -translate-y-1/2">
                    <div className="w-3.5 h-3.5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                  </div>
                )}
                {results.length > 0 && (
                  <ul className="absolute z-10 mt-1 w-full bg-popover border border-border rounded-xl shadow-lg overflow-hidden max-h-44 overflow-y-auto">
                    {results.map((lead) => (
                      <li key={lead.id}>
                        <button
                          type="button"
                          onClick={() => { setSelectedLead(lead); setResults([]); setQuery('') }}
                          className="w-full px-4 py-2.5 text-left hover:bg-muted transition-colors"
                        >
                          <p className="text-sm font-medium text-foreground truncate">{lead.name}</p>
                          <p className="text-xs text-muted-foreground truncate">
                            {lead.email ?? lead.phone ?? '—'}
                          </p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Batch warning */}
        {mode === 'all' && (
          <p className="mb-4 text-sm text-amber-700 bg-amber-50 border border-amber-200 dark:text-amber-300 dark:bg-amber-900/20 dark:border-amber-700/50 rounded-xl px-4 py-3">
            Até 100 leads serão processados em sequência.
          </p>
        )}

        {/* Flow validation summary */}
        {isFlowValid ? (
          <div className="mb-4 flex items-center gap-2 px-3 py-2.5 bg-green-50 border border-green-200 dark:bg-green-950/30 dark:border-green-800 rounded-xl">
            <CheckCircle size={15} className="text-green-600 dark:text-green-400 flex-shrink-0" />
            <span className="text-xs font-medium text-green-700 dark:text-green-400">Fluxo validado — pronto para executar</span>
          </div>
        ) : (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/30 overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-red-200 dark:border-red-800">
              <Warning size={14} className="text-red-600 dark:text-red-400 flex-shrink-0" />
              <span className="text-xs font-semibold text-red-700 dark:text-red-400">
                {validationIssues.length} problema{validationIssues.length > 1 ? 's' : ''} encontrado{validationIssues.length > 1 ? 's' : ''}
              </span>
            </div>
            <ul className="px-3 py-2 space-y-1.5">
              {validationIssues.map((issue, i) => (
                <li key={i} className="flex items-start gap-1.5">
                  <span className="text-red-400 dark:text-red-500 mt-0.5 flex-shrink-0">•</span>
                  <span className="text-xs text-red-700 dark:text-red-400">
                    {issue.nodeLabel && issue.nodeId
                      ? <><span className="font-medium">{issue.nodeLabel}:</span> {issue.message}</>
                      : issue.message
                    }
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Run button */}
        <button
          type="button"
          onClick={handleRun}
          disabled={!canRun || isRunning}
          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isRunning ? (
            <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
          ) : (
            <Play size={15} weight="fill" />
          )}
          {isRunning ? 'Executando…' : 'Executar'}
        </button>
      </div>
    </div>
  )
}
