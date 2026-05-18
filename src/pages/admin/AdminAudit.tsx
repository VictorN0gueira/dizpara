import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ListChecks, CircleNotch, CaretRight, CaretDown, DownloadSimple } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import type { DbAdminAuditLog, AdminAction } from '@/types/database'

interface AuditRow extends DbAdminAuditLog {
  admin_name?: string
  target_org_name?: string
}

const ACTION_LABELS: Record<AdminAction, { label: string; color: string }> = {
  update_org_plan:        { label: 'Mudou plano',         color: 'bg-blue-500/10 text-blue-500 border-blue-500/30' },
  update_org_leads:       { label: 'Ajustou leads_limit', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  create_user_org:        { label: 'Criou usuário+org',   color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
  suspend_org:            { label: 'Suspendeu org',       color: 'bg-red-500/10 text-red-500 border-red-500/30' },
  unsuspend_org:          { label: 'Reativou org',        color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
  grant_admin:            { label: 'Promoveu admin',      color: 'bg-purple-500/10 text-purple-500 border-purple-500/30' },
  revoke_admin:           { label: 'Revogou admin',       color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  rename_org:             { label: 'Renomeou org',        color: 'bg-blue-500/10 text-blue-500 border-blue-500/30' },
  reset_org_leads_cycle:  { label: 'Resetou ciclo',       color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  delete_org:             { label: 'Excluiu org',         color: 'bg-red-500/10 text-red-500 border-red-500/30' },
  update_user_profile:    { label: 'Editou usuário',      color: 'bg-blue-500/10 text-blue-500 border-blue-500/30' },
  reset_user_password:    { label: 'Resetou senha',       color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  delete_user:            { label: 'Excluiu usuário',     color: 'bg-red-500/10 text-red-500 border-red-500/30' },
}

export default function AdminAudit() {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [actionFilter, setActionFilter] = useState<'all' | AdminAction>('all')
  const [adminFilter, setAdminFilter] = useState<string>('all')

  const { data: logs = [], isLoading } = useQuery<AuditRow[]>({
    queryKey: ['admin-audit', actionFilter, adminFilter],
    queryFn: async () => {
      let q = supabase.from('admin_audit_log')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500)
      if (actionFilter !== 'all') q = q.eq('action', actionFilter)
      if (adminFilter !== 'all') q = q.eq('admin_id', adminFilter)
      const { data, error } = await q
      if (error) throw error
      return (data ?? []) as AuditRow[]
    },
  })

  function exportCsv() {
    const headers = ['created_at', 'admin_id', 'admin_name', 'action', 'target_org_id', 'target_org_name', 'target_user_id', 'ip_address', 'before', 'after', 'metadata']
    const rows = logs.map(l => [
      l.created_at,
      l.admin_id,
      adminMap.get(l.admin_id) ?? '',
      l.action,
      l.target_org_id ?? '',
      l.target_org_id ? (orgMap.get(l.target_org_id) ?? '') : '',
      l.target_user_id ?? '',
      l.ip_address ?? '',
      l.before ? JSON.stringify(l.before) : '',
      l.after  ? JSON.stringify(l.after) : '',
      l.metadata ? JSON.stringify(l.metadata) : '',
    ])
    const csv = [headers, ...rows].map(r =>
      r.map(cell => {
        let s = String(cell ?? '')
        // CSV injection guard: prefixa apóstrofo em células que comecem com
        // caracteres que o Excel/LibreOffice interpretam como fórmula (=, +, -, @, tab, CR).
        // Sem isso, um org owner malicioso renomeando a org pra =cmd|..!A1 conseguiria
        // executar fórmula no Excel do admin quando ele abrisse o CSV exportado.
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
      }).join(',')
    ).join('\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  // Hydrate admin + org names em paralelo.
  // admin_id pode ser null (FK ON DELETE SET NULL após migration 026).
  const adminIds = [...new Set(logs.map(l => l.admin_id).filter((x): x is string => !!x))]
  const orgIds = [...new Set(logs.map(l => l.target_org_id).filter(Boolean))] as string[]
  const { data: profiles = [] } = useQuery({
    queryKey: ['audit-profiles', adminIds.join(',')],
    queryFn: async () => {
      if (adminIds.length === 0) return []
      const { data } = await supabase.from('profiles').select('id, name').in('id', adminIds)
      return (data ?? []) as { id: string; name: string }[]
    },
    enabled: adminIds.length > 0,
  })

  // Lista de TODOS os platform admins (independente dos filtros aplicados)
  // pra povoar o dropdown sem sumir admins quando filtro action ativa.
  const { data: allAdminProfiles = [] } = useQuery({
    queryKey: ['all-platform-admin-profiles'],
    queryFn: async () => {
      const { data: pa } = await supabase.from('platform_admins').select('user_id')
      const ids = (pa ?? []).map((r: { user_id: string }) => r.user_id)
      if (ids.length === 0) return []
      const { data } = await supabase.from('profiles').select('id, name').in('id', ids)
      return (data ?? []) as { id: string; name: string }[]
    },
  })
  const { data: orgs = [] } = useQuery({
    queryKey: ['audit-orgs', orgIds.join(',')],
    queryFn: async () => {
      if (orgIds.length === 0) return []
      const { data } = await supabase.from('organizations').select('id, name').in('id', orgIds)
      return (data ?? []) as { id: string; name: string }[]
    },
    enabled: orgIds.length > 0,
  })
  const adminMap = new Map(profiles.map(p => [p.id, p.name]))
  const orgMap = new Map(orgs.map(o => [o.id, o.name]))

  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
          <ListChecks size={20} weight="fill" className="text-purple-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">Auditoria</h1>
          <p className="text-sm text-muted-foreground">Histórico das últimas 500 ações administrativas{logs.length === 500 ? ' (truncado)' : ''}</p>
        </div>
      </div>

      <div className="bg-card border rounded-2xl p-3 flex flex-wrap items-center gap-2">
        <select
          value={actionFilter}
          onChange={e => setActionFilter(e.target.value as 'all' | AdminAction)}
          className="h-9 px-3 rounded-md border bg-background text-sm"
        >
          <option value="all">Todas as ações</option>
          {(Object.keys(ACTION_LABELS) as AdminAction[]).map(k => (
            <option key={k} value={k}>{ACTION_LABELS[k].label}</option>
          ))}
        </select>
        <select
          value={adminFilter}
          onChange={e => setAdminFilter(e.target.value)}
          className="h-9 px-3 rounded-md border bg-background text-sm"
        >
          <option value="all">Todos os admins</option>
          {allAdminProfiles.map(p => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <div className="flex-1" />
        <Button size="sm" variant="outline" onClick={exportCsv} disabled={logs.length === 0}>
          <DownloadSimple size={13} /> Exportar CSV
        </Button>
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : logs.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            Nenhuma ação registrada ainda.
          </div>
        ) : (
          <div className="divide-y">
            {logs.map(log => {
              const isOpen = expanded === log.id
              const meta = ACTION_LABELS[log.action] ?? { label: log.action, color: 'bg-zinc-500/10 text-zinc-500 border-zinc-500/30' }
              return (
                <div key={log.id}>
                  <button
                    onClick={() => setExpanded(isOpen ? null : log.id)}
                    className="w-full px-5 py-3 flex items-center gap-3 hover:bg-muted/40 transition-colors text-left"
                  >
                    {isOpen ? <CaretDown size={14} className="text-muted-foreground" /> : <CaretRight size={14} className="text-muted-foreground" />}
                    <span className={`text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${meta.color}`}>
                      {meta.label}
                    </span>
                    <div className="flex-1 min-w-0 text-sm">
                      <span className="font-medium">
                        {log.admin_id
                          ? (adminMap.get(log.admin_id) ?? log.admin_id.slice(0, 8))
                          : <span className="italic text-muted-foreground">admin deletado</span>}
                      </span>
                      {log.target_org_id && (
                        <>
                          <span className="text-muted-foreground"> em </span>
                          <span className="font-medium">{orgMap.get(log.target_org_id) ?? log.target_org_id.slice(0, 8)}</span>
                        </>
                      )}
                    </div>
                    <span className="text-[11px] text-muted-foreground tabular-nums flex-shrink-0">
                      {new Date(log.created_at).toLocaleString('pt-BR')}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 pt-1 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <JsonBlock label="Antes" data={log.before} />
                      <JsonBlock label="Depois" data={log.after} />
                      {log.metadata && (
                        <div className="md:col-span-2">
                          <JsonBlock label="Metadata" data={log.metadata} />
                        </div>
                      )}
                      <p className="md:col-span-2 text-[10px] text-muted-foreground/70 font-mono">
                        audit_id: {log.id} {log.ip_address && `· IP: ${log.ip_address}`}
                      </p>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function JsonBlock({ label, data }: { label: string; data: unknown }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold mb-1">{label}</p>
      <pre className="bg-muted/30 border rounded-lg p-3 text-[11px] overflow-x-auto whitespace-pre-wrap break-words">
        {data ? JSON.stringify(data, null, 2) : '—'}
      </pre>
    </div>
  )
}
