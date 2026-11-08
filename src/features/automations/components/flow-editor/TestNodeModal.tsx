import { useState, useEffect, useRef } from 'react'
import { X, MagnifyingGlass, Play } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { buildOrIlikeTerm } from '@/shared/lib/postgrestEscape'
import { FlowNodeIOPanel } from './FlowNodeIOPanel'
import { MediaAvisoBanner } from './MediaAvisoBanner'
import type { FlowNodeLog } from './types'

type Lead = { id: string; name: string; email: string | null; phone: string | null }

type Props = {
  flowId: string
  nodeId: string
  orgId: string
  onClose: () => void
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

export function TestNodeModal({ flowId, nodeId, orgId, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Lead[]>([])
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null)
  const [isTesting, setIsTesting] = useState(false)
  const [result, setResult] = useState<{ node: FlowNodeLog; simulated: boolean } | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([])
      return
    }
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(async () => {
      const q = buildOrIlikeTerm(query.trim())
      const { data, error } = await supabase
        .from('leads')
        .select('id, name, email, phone')
        .or(`name.ilike.${q},email.ilike.${q},phone.ilike.${q}`)
        .eq('org_id', orgId)
        // Oportunidades do Radar pendentes/recusadas não são leads de verdade —
        // testar um nó de fluxo pode disparar envio real, nunca deveria alcançar
        // um negócio ainda não revisado/aceito.
        .or('radar_status.is.null,radar_status.eq.aceito')
        .limit(8)
      if (!error && data) setResults(data as Lead[])
    }, 300)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [query, orgId])

  async function handleTest() {
    if (!selectedLead) return
    setIsTesting(true)
    setResult(null)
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
          test_node: true,
          flow_id: flowId,
          node_id: nodeId,
          lead_id: selectedLead.id,
        }),
      })

      const json = await res.json()
      if (!res.ok) {
        toast.error(json.error ?? 'Erro ao testar nó')
        return
      }

      setResult({
        node: { node_id: nodeId, type: '', status: json.error ? 'error' : 'success', duration_ms: 0, input: json.input, output: json.output, error: json.error ?? undefined },
        simulated: Boolean(json.simulated),
      })
    } catch {
      toast.error('Erro de conexão ao testar o nó')
    } finally {
      setIsTesting(false)
    }
  }

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-[480px] max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Testar nó</h3>
          <button
            className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3">
          {!selectedLead ? (
            <>
              <div className="relative">
                <MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                <input
                  autoFocus
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar lead por nome, email ou telefone…"
                  className="w-full pl-7 pr-2 py-1.5 text-[12px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/40"
                />
              </div>
              <div className="flex flex-col gap-1 max-h-[240px] overflow-y-auto">
                {results.map((lead) => (
                  <button
                    key={lead.id}
                    className="text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 border border-transparent hover:border-slate-200 dark:hover:border-slate-700"
                    onClick={() => setSelectedLead(lead)}
                  >
                    <p className="text-[12px] font-medium text-slate-800 dark:text-slate-100">{lead.name}</p>
                    <p className="text-[10px] text-slate-400 dark:text-slate-500">{lead.email ?? lead.phone ?? '—'}</p>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <div>
                  <p className="text-[12px] font-medium text-slate-800 dark:text-slate-100">{selectedLead.name}</p>
                  <p className="text-[10px] text-slate-400 dark:text-slate-500">{selectedLead.email ?? selectedLead.phone ?? '—'}</p>
                </div>
                <button
                  className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline"
                  onClick={() => { setSelectedLead(null); setResult(null) }}
                >
                  Trocar
                </button>
              </div>

              <button
                type="button"
                disabled={isTesting}
                onClick={handleTest}
                className="flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-[12px] font-medium"
              >
                <Play size={13} weight="fill" />
                {isTesting ? 'Testando…' : 'Executar teste'}
              </button>

              {result && (
                <div className="flex flex-col gap-2">
                  <span
                    className={`self-start text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                      result.simulated ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300' : 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300'
                    }`}
                  >
                    {result.simulated ? 'Simulado' : 'Executado de verdade'}
                  </span>
                  <MediaAvisoBanner node={result.node} />
                  <FlowNodeIOPanel node={result.node} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
