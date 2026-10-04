import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X, ClockCounterClockwise } from '@phosphor-icons/react'
import type { Viewport } from '@xyflow/react'
import { supabase } from '@/shared/lib/supabase'
import type { FlowNode, FlowEdge } from './types'

type FlowVersion = {
  id: string
  nodes: FlowNode[]
  edges: FlowEdge[]
  viewport: Viewport
  trigger_type: string | null
  trigger_types: string[] | null
  created_at: string
}

type Props = {
  flowId: string
  onClose: () => void
  onRestore: (version: FlowVersion) => Promise<void>
}

function formatRelative(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  const diffMin = Math.round(diffMs / 60_000)
  if (diffMin < 1) return 'agora mesmo'
  if (diffMin < 60) return `há ${diffMin} min`
  const diffH = Math.round(diffMin / 60)
  if (diffH < 24) return `há ${diffH}h`
  const diffD = Math.round(diffH / 24)
  return `há ${diffD}d`
}

export function FlowVersionHistoryPanel({ flowId, onClose, onRestore }: Props) {
  // Fase 4b da mega-auditoria (CRÍTICO): "Restaurar" sobrescrevia o fluxo
  // atual num único clique, sem confirmação nenhuma — diferente de toda
  // outra ação destrutiva deste projeto (excluir fluxo, excluir gatilho).
  // Como só save manual gera versão (autosave não), qualquer edição desde o
  // último save manual não existe em NENHUM lugar recuperável depois do
  // restore — perda de dado real e irreversível num clique acidental.
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const { data: versions = [], isLoading } = useQuery({
    queryKey: ['flow-versions', flowId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('flow_automation_versions')
        .select('id, nodes, edges, viewport, trigger_type, trigger_types, created_at')
        .eq('flow_id', flowId)
        .order('created_at', { ascending: false })
        .limit(20)
      if (error) throw error
      return (data ?? []) as unknown as FlowVersion[]
    },
  })

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-[420px] max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
            <ClockCounterClockwise size={16} />
            Histórico de versões
          </h3>
          <button
            className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-2">
          {isLoading && <p className="text-[12px] text-slate-400 dark:text-slate-500 text-center py-4">Carregando…</p>}
          {!isLoading && versions.length === 0 && (
            <p className="text-[12px] text-slate-400 dark:text-slate-500 text-center py-4">Nenhuma versão salva ainda.</p>
          )}
          {versions.map((v, i) => (
            <div
              key={v.id}
              className="flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <div>
                <p className="text-[12px] font-medium text-slate-800 dark:text-slate-100">
                  {i === 0 ? 'Versão mais recente' : `Versão de ${new Date(v.created_at).toLocaleString('pt-BR')}`}
                </p>
                <p className="text-[10px] text-slate-400 dark:text-slate-500">{formatRelative(v.created_at)} · {v.nodes.length} nós</p>
                {confirmingId === v.id && (
                  <p className="text-[10px] text-red-500 dark:text-red-400 mt-1">
                    Substitui o fluxo atual. Alterações desde o último salvamento manual serão perdidas.
                  </p>
                )}
              </div>
              {i > 0 && (
                confirmingId === v.id ? (
                  <div className="flex items-center gap-2 shrink-0 ml-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingId(null)}
                      className="text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:underline"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => { onRestore(v); setConfirmingId(null) }}
                      className="text-[11px] font-bold text-red-600 dark:text-red-400 hover:underline"
                    >
                      Confirmar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingId(v.id)}
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 hover:underline shrink-0 ml-2"
                  >
                    Restaurar
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
