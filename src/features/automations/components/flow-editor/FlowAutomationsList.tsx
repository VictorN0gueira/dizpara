import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Plus, PencilSimple, Trash, Lightning, ClockCounterClockwise,
  ToggleLeft, ToggleRight, Spinner, Lightning as LightningIcon, Play,
} from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import type { FlowAutomation } from './types'
import FlowRunsLog from './FlowRunsLog'
import { FlowManualRunModal } from './FlowManualRunModal'

const TRIGGER_LABELS: Record<string, string> = {
  trigger_lead_created: '⚡ Novo Lead',
  trigger_lead_status_changed: '🔄 Status Mudou',
  trigger_tag_added: '🏷️ Tag Adicionada',
  trigger_message_received: '💬 Mensagem Recebida',
  trigger_form_submitted: '📋 Formulário',
  trigger_lead_in_group: '👥 Adicionado a Grupo',
  trigger_campaign_sent: '📢 Campanha Enviada',
  trigger_campaign_replied: '↩️ Resposta de Campanha',
  trigger_scheduled: '⏰ Agendado',
  trigger_manual: '▶️ Manual',
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).format(new Date(iso))
}

type Props = {
  onEditFlow: (flow: FlowAutomation) => void
}

function SkeletonCard() {
  return (
    <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm p-4 animate-pulse">
      <div className="h-5 bg-slate-200 dark:bg-slate-700 rounded w-1/3 mb-3" />
      <div className="h-4 bg-slate-100 dark:bg-slate-800 rounded w-1/2 mb-2" />
      <div className="h-4 bg-slate-100 dark:bg-slate-800 rounded w-2/3" />
    </div>
  )
}

export default function FlowAutomationsList({ onEditFlow }: Props) {
  const { org, profile, flowAutomationsLimit, isAdmin } = useOrg()
  const orgId = org?.id
  const userId = profile?.id
  const queryClient = useQueryClient()

  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [expandedRunsId, setExpandedRunsId] = useState<string | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; activeRuns: number } | null>(null)
  const [checkingDeleteId, setCheckingDeleteId] = useState<string | null>(null)
  const [manualRunFlow, setManualRunFlow] = useState<FlowAutomation | null>(null)

  const { data: flows = [], isLoading } = useQuery({
    queryKey: ['flow-automations', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('flow_automations')
        .select('*')
        .eq('org_id', orgId!)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as FlowAutomation[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  const isAtFlowLimit = flows.length >= flowAutomationsLimit

  useEffect(() => {
    if (!orgId) return
    const channel = supabase
      .channel(`flow-automations-${orgId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'flow_automations',
        filter: `org_id=eq.${orgId}`,
      }, () => queryClient.invalidateQueries({ queryKey: ['flow-automations', orgId] }))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [orgId, queryClient])

  const createFlow = useMutation({
    mutationFn: async (name: string) => {
      const { data, error } = await supabase
        .from('flow_automations')
        .insert({ org_id: orgId!, name, created_by: userId } as never)
        .select()
        .single()
      if (error) throw error
      return data as unknown as FlowAutomation
    },
    onSuccess: (flow) => {
      queryClient.invalidateQueries({ queryKey: ['flow-automations', orgId] })
      setShowCreate(false)
      setNewName('')
      onEditFlow(flow)
      toast.success('Fluxo criado!')
    },
    onError: (error: unknown) => {
      const pgError = error as { hint?: string }
      if (pgError?.hint === 'plan_limit_exceeded:flow_automations') {
        toast.error(
          isAdmin
            ? `Limite de ${flowAutomationsLimit} Fluxo(s) PLUS atingido. Faça upgrade do plano.`
            : `Limite de Fluxos PLUS atingido. Peça ao administrador para fazer upgrade.`
        )
        return
      }
      toast.error('Erro ao criar fluxo')
    },
  })

  const toggleEnabled = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const { error } = await supabase
        .from('flow_automations')
        .update({ enabled } as never)
        .eq('id', id)
        .eq('org_id', orgId!)
      if (error) throw error
    },
    onMutate: async ({ id, enabled }) => {
      await queryClient.cancelQueries({ queryKey: ['flow-automations', orgId] })
      const previous = queryClient.getQueryData<FlowAutomation[]>(['flow-automations', orgId])
      queryClient.setQueryData<FlowAutomation[]>(
        ['flow-automations', orgId],
        old => (old ?? []).map(f => f.id === id ? { ...f, enabled } : f),
      )
      return { previous }
    },
    onError: (_, __, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(['flow-automations', orgId], ctx.previous)
      toast.error('Erro ao alterar status')
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['flow-automations', orgId] }),
  })

  const deleteFlow = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from('flow_automations')
        .delete()
        .eq('id', id)
        .eq('org_id', orgId!)
      if (error) throw error
    },
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['flow-automations', orgId] })
      const previous = queryClient.getQueryData<FlowAutomation[]>(['flow-automations', orgId])
      queryClient.setQueryData<FlowAutomation[]>(
        ['flow-automations', orgId],
        old => (old ?? []).filter(f => f.id !== id),
      )
      if (expandedRunsId === id) setExpandedRunsId(null)
      return { previous }
    },
    onError: (_, __, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(['flow-automations', orgId], ctx.previous)
      toast.error('Erro ao excluir fluxo')
    },
    onSuccess: () => {
      setDeleteConfirm(null)
      toast.success('Fluxo excluído')
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['flow-automations', orgId] }),
  })

  async function handleDeleteClick(flowId: string) {
    setCheckingDeleteId(flowId)
    try {
      const { count } = await supabase
        .from('flow_automation_runs')
        .select('*', { count: 'exact', head: true })
        .eq('flow_id', flowId)
        .eq('org_id', orgId!)
        .in('status', ['running', 'pending'])
      setDeleteConfirm({ id: flowId, activeRuns: count ?? 0 })
    } finally {
      setCheckingDeleteId(null)
    }
  }

  function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed) return
    createFlow.mutate(trimmed)
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 flex-wrap">
          <LightningIcon weight="fill" className="text-violet-600 dark:text-violet-400" size={20} />
          <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100">Fluxos PLUS</h2>
          <span className="text-xs bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 px-2 py-0.5 rounded-full font-medium">
            {flows.length}/{flowAutomationsLimit}
          </span>
          {isAtFlowLimit && (
            isAdmin ? (
              <Link
                to="/billing"
                className="text-xs bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-full font-medium hover:bg-amber-200 dark:hover:bg-amber-900/60 transition-colors"
              >
                Fazer upgrade
              </Link>
            ) : (
              <span className="text-xs bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-full font-medium">
                Limite atingido
              </span>
            )
          )}
        </div>
        <button
          onClick={() => setShowCreate(v => !v)}
          disabled={isAtFlowLimit}
          title={isAtFlowLimit ? `Limite de ${flowAutomationsLimit} fluxo(s) atingido para o seu plano` : undefined}
          className="flex items-center gap-1.5 bg-violet-600 hover:bg-violet-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium px-3 py-1.5 rounded-lg transition-colors"
        >
          <Plus size={15} weight="bold" />
          Novo Fluxo
        </button>
      </div>

      {/* Inline create form */}
      {showCreate && (
        <form
          onSubmit={handleCreateSubmit}
          className="flex gap-2 items-center bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 rounded-xl px-4 py-3"
        >
          <input
            autoFocus
            value={newName}
            onChange={e => setNewName(e.target.value)}
            placeholder="Nome do fluxo…"
            className="flex-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400"
          />
          <button
            type="submit"
            disabled={createFlow.isPending || !newName.trim()}
            className="bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-1.5 rounded-lg transition-colors flex items-center gap-1"
          >
            {createFlow.isPending && <Spinner size={14} className="animate-spin" />}
            Criar
          </button>
          <button
            type="button"
            onClick={() => { setShowCreate(false); setNewName('') }}
            className="text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 text-sm px-2 py-1.5"
          >
            Cancelar
          </button>
        </form>
      )}

      {/* Loading */}
      {isLoading && (
        <div className="flex flex-col gap-3">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      )}

      {/* Empty state */}
      {!isLoading && flows.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 gap-4 text-center">
          <div className="w-14 h-14 rounded-full bg-violet-100 dark:bg-violet-900/40 flex items-center justify-center">
            <Lightning size={28} weight="duotone" className="text-violet-500 dark:text-violet-400" />
          </div>
          <div>
            <p className="font-semibold text-slate-700 dark:text-slate-200">Nenhum fluxo criado ainda</p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Automatize ações com gatilhos e condições</p>
          </div>
          <button
            onClick={() => setShowCreate(true)}
            className="bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors"
          >
            Criar primeiro fluxo
          </button>
        </div>
      )}

      {/* Manual run modal */}
      {manualRunFlow && orgId && (
        <FlowManualRunModal
          flow={manualRunFlow}
          orgId={orgId}
          onClose={() => setManualRunFlow(null)}
        />
      )}

      {/* Flow cards */}
      {!isLoading && flows.map(flow => (
        <div key={flow.id} className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm hover:shadow-md transition-shadow">
          <div className="p-4">
            {/* Card header */}
            <div className="flex items-start justify-between gap-2 mb-2">
              <div className="flex-1 min-w-0">
                <span className="font-semibold text-slate-800 dark:text-slate-100 text-base leading-tight block truncate">
                  {flow.name}
                </span>
                {(flow.trigger_types?.[0] ?? flow.trigger_type) && (
                  <span className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 block">
                    {TRIGGER_LABELS[flow.trigger_types?.[0] ?? flow.trigger_type ?? ''] ?? (flow.trigger_types?.[0] ?? flow.trigger_type)}
                  </span>
                )}
              </div>
              <span className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${
                flow.enabled
                  ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
              }`}>
                {flow.enabled ? 'Ativo' : 'Inativo'}
              </span>
            </div>

            {/* Stats row */}
            <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400 mb-3">
              <span>{flow.run_count} execu{flow.run_count === 1 ? 'ção' : 'ções'}</span>
              {flow.last_run_at && (
                <span>Última: {formatDate(flow.last_run_at)}</span>
              )}
            </div>

            {/* Actions footer */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => toggleEnabled.mutate({ id: flow.id, enabled: !flow.enabled })}
                className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-800 dark:hover:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                title={flow.enabled ? 'Desativar' : 'Ativar'}
              >
                {flow.enabled
                  ? <ToggleRight size={15} weight="fill" className="text-emerald-500" />
                  : <ToggleLeft size={15} className="text-slate-400 dark:text-slate-500" />
                }
                {flow.enabled ? 'Ativo' : 'Inativo'}
              </button>

              <button
                onClick={() => onEditFlow(flow)}
                className="flex items-center gap-1 text-xs text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800 rounded-lg px-2.5 py-1.5 hover:bg-violet-50 dark:hover:bg-violet-950/40 transition-colors"
              >
                <PencilSimple size={13} />
                Editar
              </button>

              <button
                onClick={() => setManualRunFlow(flow)}
                className="flex items-center gap-1 text-xs text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-lg px-2.5 py-1.5 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                title="Executar manualmente"
              >
                <Play size={13} weight="fill" />
                Executar
              </button>

              <button
                onClick={() => setExpandedRunsId(expandedRunsId === flow.id ? null : flow.id)}
                className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <ClockCounterClockwise size={13} />
                Histórico
              </button>

              {deleteConfirm?.id === flow.id ? (
                <div className="flex items-center gap-1 ml-auto flex-wrap">
                  <span className="text-xs text-red-600 dark:text-red-400">
                    {deleteConfirm.activeRuns > 0
                      ? `${deleteConfirm.activeRuns} execução(ões) ativa(s) será(ão) cancelada(s). Confirmar?`
                      : 'Confirmar exclusão?'}
                  </span>
                  <button
                    onClick={() => deleteFlow.mutate(flow.id)}
                    disabled={deleteFlow.isPending}
                    className="text-xs bg-red-600 hover:bg-red-700 text-white px-2 py-1 rounded-lg transition-colors"
                  >
                    Sim
                  </button>
                  <button
                    onClick={() => setDeleteConfirm(null)}
                    className="text-xs border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 px-2 py-1 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    Não
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => handleDeleteClick(flow.id)}
                  disabled={checkingDeleteId === flow.id}
                  className="flex items-center gap-1 text-xs text-red-500 dark:text-red-400 border border-red-100 dark:border-red-900/50 rounded-lg px-2.5 py-1.5 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors ml-auto disabled:opacity-50"
                >
                  <Trash size={13} />
                  {checkingDeleteId === flow.id ? '...' : 'Excluir'}
                </button>
              )}
            </div>
          </div>

          {/* Inline runs log */}
          {expandedRunsId === flow.id && orgId && (
            <div className="border-t border-slate-100 dark:border-slate-800 px-4 py-3 bg-slate-50 dark:bg-slate-800/50 rounded-b-xl">
              <FlowRunsLog flowId={flow.id} orgId={orgId} />
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
