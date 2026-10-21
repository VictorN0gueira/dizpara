import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ListChecks, CircleNotch, CaretRight, CaretDown, DownloadSimple, X } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { PaginationControls } from '@/shared/ui/pagination-controls'
import type { DbAdminAuditLog, AdminAction } from '@/shared/types/database'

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
  extend_grace_period:    { label: 'Estendeu grace',      color: 'bg-orange-500/10 text-orange-500 border-orange-500/30' },
  reset_ai_quota:         { label: 'Resetou quota IA',    color: 'bg-violet-500/10 text-violet-500 border-violet-500/30' },
  disconnect_wa_instances:{ label: 'Desconectou WA',      color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  grant_trial:            { label: 'Concedeu trial',      color: 'bg-purple-500/10 text-purple-500 border-purple-500/30' },
  create_org_member:      { label: 'Criou membro',        color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
  adjust_whatsapp_campaign_limit: { label: 'Ajustou cota WA', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  reset_whatsapp_campaign_quota:  { label: 'Resetou cota WA', color: 'bg-violet-500/10 text-violet-500 border-violet-500/30' },
  grant_refund_exception: { label: 'Concedeu reembolso extra', color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
  update_org_storage_cap: { label: 'Ajustou base de leads', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  recount_leads_stored:   { label: 'Recontou base de leads', color: 'bg-violet-500/10 text-violet-500 border-violet-500/30' },
  set_wa_warmup_level:    { label: 'Ajustou aquecimento WA', color: 'bg-orange-500/10 text-orange-500 border-orange-500/30' },
  // Fase 9 do plano Anti-ban v3
  set_wa_risk_profile:    { label: 'Ajustou perfil de risco WA', color: 'bg-orange-500/10 text-orange-500 border-orange-500/30' },
  clear_wa_throttle:      { label: 'Limpou freio de saúde WA', color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  get_wa_instance_health: { label: 'Consultou saúde WA',    color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  get_wa_instance_events: { label: 'Consultou histórico WA', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  get_wa_ip_pool_status:  { label: 'Consultou pool de IP',  color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  force_recheck_wa_connection: { label: 'Forçou reconciliação de conexão WA', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  // Ultimate Code Review Fase 6
  grant_extra_leads:              { label: 'Concedeu leads extras',    color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
  grant_extra_ai_qualifications:  { label: 'Concedeu qualificações IA extras', color: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30' },
  revoke_extra_leads:             { label: 'Removeu leads extras',     color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  revoke_extra_ai_qualifications: { label: 'Removeu qualificações IA extras', color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  // Transferir membro entre orgs
  transfer_member:        { label: 'Transferiu membro',    color: 'bg-indigo-500/10 text-indigo-500 border-indigo-500/30' },
  // Bloco E: kill-switch administrativo do canal WhatsApp Oficial (Meta) --
  // 1 action pros 2 sentidos (bloquear/desbloquear), ver before/after no detalhe.
  set_official_whatsapp_blocked: { label: 'Alterou bloqueio WhatsApp Oficial', color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
  // Bloco 7 (Fase 2): reconciliação de webhook Meta via painel admin
  reconcile_meta_webhook: { label: 'Reconciliou webhook Meta', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  // Migration 536 (Task 2): limites de recurso customizados por org (plano Business "sob medida") --
  // ACTION_LABELS é Record<AdminAction, ...> exaustivo, então essa entrada é obrigatória pro build
  // (achado ao rodar `pnpm build` durante a Task 2, não estava previsto no plano).
  update_org_resource_limits: { label: 'Ajustou limites customizados', color: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/30' },
  // Fase 10 do plano mestre do servidor MCP (2026-10-21): controle de abuso sobre
  // tokens de API/conexões MCP/webhooks de uma org.
  admin_revoke_connection:        { label: 'Revogou token/conexão',   color: 'bg-red-500/10 text-red-500 border-red-500/30' },
  admin_disable_webhook_endpoint: { label: 'Desativou webhook',       color: 'bg-red-500/10 text-red-500 border-red-500/30' },
  admin_set_org_mcp_enabled:      { label: 'Alterou interruptor MCP da org', color: 'bg-amber-500/10 text-amber-600 border-amber-500/30' },
}

const PAGE_SIZE = 50

export default function AdminAudit() {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [actionFilter, setActionFilter] = useState<'all' | AdminAction>('all')
  const [adminFilter, setAdminFilter] = useState<string>('all')
  const [orgFilter, setOrgFilter] = useState<string>('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const [isExporting, setIsExporting] = useState(false)

  // Reseta paginação quando qualquer filtro muda
  useEffect(() => { setPage(1) }, [actionFilter, adminFilter, orgFilter, dateFrom, dateTo])

  const hasActiveFilter = actionFilter !== 'all' || adminFilter !== 'all' || orgFilter !== 'all' || !!dateFrom || !!dateTo

  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: AuditRow[]; total: number }>({
    queryKey: ['admin-audit', actionFilter, adminFilter, orgFilter, dateFrom, dateTo, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('admin_audit_log')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (actionFilter !== 'all') q = q.eq('action', actionFilter)
      if (adminFilter !== 'all') q = q.eq('admin_id', adminFilter)
      if (orgFilter !== 'all') q = q.eq('target_org_id', orgFilter)
      // Parsear como hora local (T00:00:00 sem Z) para evitar deslocamento UTC vs BRT
      if (dateFrom) q = q.gte('created_at', new Date(`${dateFrom}T00:00:00`).toISOString())
      if (dateTo) {
        const end = new Date(`${dateTo}T00:00:00`)
        end.setDate(end.getDate() + 1)
        q = q.lt('created_at', end.toISOString())
      }
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as AuditRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  const EXPORT_LIMIT = 5000

  // Desacoplado de `logs` (a página exibida na tela) de propósito -- com
  // paginação por página fixa, `logs` nunca tem mais que PAGE_SIZE linhas, e
  // o CSV desta tela é de compliance/auditoria (precisa do recorte FILTRADO
  // inteiro, não só da página aberta no momento do clique). Busca própria,
  // com os mesmos filtros e ORDER BY, teto de segurança em EXPORT_LIMIT pra
  // não travar o navegador nem baixar um CSV de tamanho descontrolado.
  async function exportCsv() {
    setIsExporting(true)
    try {
      let q = supabase.from('admin_audit_log')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .limit(EXPORT_LIMIT)
      if (actionFilter !== 'all') q = q.eq('action', actionFilter)
      if (adminFilter !== 'all') q = q.eq('admin_id', adminFilter)
      if (orgFilter !== 'all') q = q.eq('target_org_id', orgFilter)
      if (dateFrom) q = q.gte('created_at', new Date(`${dateFrom}T00:00:00`).toISOString())
      if (dateTo) {
        const end = new Date(`${dateTo}T00:00:00`)
        end.setDate(end.getDate() + 1)
        q = q.lt('created_at', end.toISOString())
      }
      const { data, error, count } = await q
      if (error) { toast.error(error.message); return }
      const exportRows = (data ?? []) as AuditRow[]
      if (exportRows.length === 0) {
        toast.warning('Nada para exportar com estes filtros.')
        return
      }
      if ((count ?? 0) > exportRows.length) {
        toast.warning(`Exportando os ${exportRows.length} registros mais recentes de ${count} filtrados — refine os filtros (ex. período) pra exportar tudo.`)
      }

      // Hidrata admin/org pro recorte EXPORTADO -- pode conter linhas de fora
      // da página exibida na tela, então não dá pra reusar adminMap/orgMap
      // (esses só cobrem `logs`, a página atual).
      const exportAdminIds = [...new Set(exportRows.map(l => l.admin_id).filter((x): x is string => !!x))]
      const exportOrgIds = [...new Set(exportRows.map(l => l.target_org_id).filter(Boolean))] as string[]
      const [adminsRes, orgsRes] = await Promise.all([
        exportAdminIds.length > 0
          ? supabase.from('profiles').select('id, name').in('id', exportAdminIds)
          : Promise.resolve({ data: [] as { id: string; name: string }[], error: null }),
        exportOrgIds.length > 0
          ? supabase.from('organizations').select('id, name').in('id', exportOrgIds)
          : Promise.resolve({ data: [] as { id: string; name: string }[], error: null }),
      ])
      // Falha na hidratação não deve impedir o download (o CSV ainda é válido,
      // só com nomes vazios) mas precisa avisar -- silenciar isso numa tela de
      // compliance deixaria `admin_name`/`target_org_name` vazios em todas as
      // linhas sem nenhum sinal de que os dados estão incompletos.
      if (adminsRes.error || orgsRes.error) {
        toast.warning('Não foi possível carregar nomes de admin/organização para todas as linhas — o CSV usará os IDs brutos nesses casos.')
      }
      const exportAdminMap = new Map((adminsRes.data ?? []).map(p => [p.id, p.name]))
      const exportOrgMap = new Map((orgsRes.data ?? []).map(o => [o.id, o.name]))

      // ip_address omitido do CSV (dado pessoal — LGPD Art. 5º)
      const headers = ['created_at', 'admin_id', 'admin_name', 'action', 'target_org_id', 'target_org_name', 'target_user_id', 'before', 'after', 'metadata']
      const rows = exportRows.map(l => [
        l.created_at,
        l.admin_id,
        exportAdminMap.get(l.admin_id) ?? '',
        l.action,
        l.target_org_id ?? '',
        l.target_org_id ? (exportOrgMap.get(l.target_org_id) ?? '') : '',
        l.target_user_id ?? '',
        l.before ? JSON.stringify(l.before) : '',
        l.after ? JSON.stringify(l.after) : '',
        l.metadata ? JSON.stringify(l.metadata) : '',
      ])
      const csv = [headers, ...rows].map(r =>
        r.map(cell => {
          let s = String(cell ?? '')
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
    } finally {
      setIsExporting(false)
    }
  }

  // Hydrate admin + org names em paralelo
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

  // Lista de TODAS as orgs para o dropdown de filtro
  const { data: allOrgs = [] } = useQuery({
    queryKey: ['admin-audit-all-orgs'],
    queryFn: async () => {
      const { data } = await supabase.from('organizations').select('id, name').order('name')
      return (data ?? []) as { id: string; name: string }[]
    },
    staleTime: 120_000,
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
          <p className="text-sm text-muted-foreground">
            {totalCount === 0 ? 'Sem registros' : `${totalCount} ação${totalCount !== 1 ? 'ões' : ''}`}
            {hasActiveFilter ? ' com filtros aplicados' : ''}
          </p>
        </div>
      </div>

      {/* Filtros */}
      <div className="bg-card border rounded-2xl p-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <CustomSelect
            value={actionFilter}
            onValueChange={v => setActionFilter(v as 'all' | AdminAction)}
            options={[
              { value: 'all', label: 'Todas as ações' },
              ...(Object.keys(ACTION_LABELS) as AdminAction[]).map(k => ({ value: k, label: ACTION_LABELS[k].label })),
            ]}
            className="h-9 w-48"
          />
          <CustomSelect
            value={adminFilter}
            onValueChange={setAdminFilter}
            options={[
              { value: 'all', label: 'Todos os admins' },
              ...allAdminProfiles.map(p => ({ value: p.id, label: p.name ?? p.id })),
            ]}
            className="h-9 w-44"
          />
          <CustomSelect
            value={orgFilter}
            onValueChange={setOrgFilter}
            options={[
              { value: 'all', label: 'Todas as orgs' },
              ...allOrgs.map(o => ({ value: o.id, label: o.name })),
            ]}
            className="h-9 w-48"
          />
          <div className="flex-1" />
          <Button size="sm" variant="outline" onClick={exportCsv} disabled={totalCount === 0 || isExporting}>
            {isExporting ? <CircleNotch size={13} className="animate-spin" /> : <DownloadSimple size={13} />} Exportar CSV
          </Button>
        </div>

        {/* Filtro de datas */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>De:</span>
            <Input
              type="date"
              value={dateFrom}
              onChange={e => setDateFrom(e.target.value)}
              className="h-8 w-36 text-xs"
            />
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>Até:</span>
            <Input
              type="date"
              value={dateTo}
              onChange={e => setDateTo(e.target.value)}
              className="h-8 w-36 text-xs"
            />
          </div>
          {hasActiveFilter && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setActionFilter('all')
                setAdminFilter('all')
                setOrgFilter('all')
                setDateFrom('')
                setDateTo('')
              }}
              className="text-xs h-8 text-muted-foreground hover:text-foreground"
            >
              <X size={12} /> Limpar filtros
            </Button>
          )}
          {isFetching && !isLoading && (
            <CircleNotch size={14} className="animate-spin text-muted-foreground/50" />
          )}
        </div>
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : logs.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            Nenhuma ação registrada{hasActiveFilter ? ' com estes filtros.' : ' ainda.'}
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
                      {log.before || log.after ? (
                        <>
                          <JsonBlock label="Antes" data={log.before} />
                          <JsonBlock label="Depois" data={log.after} />
                        </>
                      ) : (
                        <p className="md:col-span-2 text-muted-foreground italic">
                          Ação de leitura — não altera dados, sem estado anterior/posterior a exibir.
                        </p>
                      )}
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

        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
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
