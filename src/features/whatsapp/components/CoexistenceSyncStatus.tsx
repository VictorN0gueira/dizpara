import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'

// Bloco D (coexistência) -- linha crua de whatsapp_history_sync_log
// (migration 523). A tabela ainda não está no tipo `Database` compartilhado
// em src/shared/types/database.ts (migration com dry-run confirmado, ainda
// não aplicada em produção no momento desta task) -- mesmo padrão de
// `.from(... as never)` + interface local já usado em InstanceHealthPanel.tsx
// pra whatsapp_instance_events, outra tabela nessa mesma situação.
interface SyncLogRow {
  sync_type: 'smb_app_state_sync' | 'history'
  phase: number
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  progress: number
  error_message: string | null
}

interface SyncSummary {
  syncType: SyncLogRow['sync_type']
  status: SyncLogRow['status']
  progress: number
  errorMessage: string | null
}

const SYNC_TYPE_LABELS: Record<SyncLogRow['sync_type'], string> = {
  smb_app_state_sync: 'Contatos da agenda',
  history: 'Histórico de mensagens',
}

const STATUS_LABELS: Record<SyncSummary['status'], string> = {
  pending: 'Aguardando início',
  in_progress: 'Sincronizando…',
  completed: 'Concluído',
  failed: 'Falhou',
}

const STATUS_COLORS: Record<SyncSummary['status'], string> = {
  pending: 'text-muted-foreground',
  in_progress: 'text-sky-600 dark:text-sky-400',
  completed: 'text-green-600 dark:text-green-400',
  failed: 'text-destructive',
}

// Cada sync_type pode acumular mais de uma linha (uma por fase 0/1/2, no
// caso de 'history' -- ver handle-history-sync.ts) -- agrega numa única
// barra por tipo, já que esta UI só precisa comunicar "indo bem" ou "travou
// em algum ponto", não o detalhe fase a fase.
function summarizeByType(rows: SyncLogRow[]): SyncSummary[] {
  const groups = new Map<SyncLogRow['sync_type'], SyncLogRow[]>()
  for (const row of rows) {
    groups.set(row.sync_type, [...(groups.get(row.sync_type) ?? []), row])
  }
  return Array.from(groups.entries()).map(([syncType, group]) => {
    const failed = group.find(r => r.status === 'failed')
    const allCompleted = group.every(r => r.status === 'completed')
    const anyInProgress = group.some(r => r.status === 'in_progress')
    const avgProgress = Math.round(group.reduce((sum, r) => sum + r.progress, 0) / group.length)
    return {
      syncType,
      status: failed ? 'failed' : allCompleted ? 'completed' : anyInProgress ? 'in_progress' : 'pending',
      progress: allCompleted ? 100 : avgProgress,
      errorMessage: failed?.error_message ?? null,
    }
  })
}

interface Props {
  instanceId: string
}

// Bloco D: instância confirmada em modo coexistência (is_on_biz_app=true) --
// mostra o progresso dos 2 syncs iniciais disparados uma única vez pelo
// backend logo após o onboarding (triggerInitialSync em
// meta-embedded-signup-callback). O selo "Também no celular" já aparece
// junto dos outros badges de status no card da instância (Connections.tsx);
// este componente cobre só o detalhe de progresso, renderizado logo abaixo.
// Sem nenhuma linha na tabela = sync ainda não disparado (ex.: reconexão,
// que nunca redispara por design) -- não é erro, só não mostra nada.
export function CoexistenceSyncStatus({ instanceId }: Props) {
  const { data: rows } = useQuery<SyncLogRow[]>({
    queryKey: ['whatsapp-history-sync-log', instanceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_history_sync_log' as never)
        .select('sync_type, phase, status, progress, error_message')
        .eq('instance_id', instanceId)
      if (error) throw error
      return (data ?? []) as unknown as SyncLogRow[]
    },
    // Enquanto a sincronização não termina, atualiza sozinha -- o usuário
    // não deveria precisar dar F5 pra ver o progresso avançar. Achado de
    // revisão (2026-10-01): sem a forma-função, o polling continuava pra
    // sempre mesmo com tudo completed/failed -- pára assim que não sobrar
    // nenhum sync_type em andamento.
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data) return 60_000
      const stillRunning = summarizeByType(data).some(
        (s) => s.status !== 'completed' && s.status !== 'failed',
      )
      return stillRunning ? 60_000 : false
    },
  })

  const summaries = summarizeByType(rows ?? [])
  if (summaries.length === 0) return null

  return (
    <div className="space-y-1.5 max-w-sm">
      {summaries.map(s => (
        <div key={s.syncType}>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">{SYNC_TYPE_LABELS[s.syncType]}</span>
            <span className={`font-semibold ${STATUS_COLORS[s.status]}`}>
              {STATUS_LABELS[s.status]}{s.status !== 'failed' ? ` · ${s.progress}%` : ''}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden mt-1">
            <div
              className={`h-full rounded-full ${s.status === 'failed' ? 'bg-destructive' : 'progress-bar-gradient'}`}
              style={{ width: `${s.status === 'failed' ? 100 : s.progress}%` }}
            />
          </div>
          {s.status === 'failed' && s.errorMessage && (
            <p className="text-[10px] text-destructive mt-0.5 truncate" title={s.errorMessage}>
              {s.errorMessage}
            </p>
          )}
        </div>
      ))}
    </div>
  )
}
