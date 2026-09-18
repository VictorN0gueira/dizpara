// Modal de detalhe do card "Transacional"/"Automação" de AdminSystem.tsx --
// lista paginada/filtrável de transactional_send_log (migration 506), mesmo
// padrão de paginação já usado em AdminAudit.tsx contra admin_audit_log
// (leitura direta da tabela via RLS, não RPC dedicada -- transactional_send_log
// já tem GRANT SELECT TO authenticated protegido por is_platform_admin() na
// policy, exatamente como admin_audit_log).
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { CustomSelect } from '@/shared/ui/custom-select'
import { PaginationControls } from '@/shared/ui/pagination-controls'

const PAGE_SIZE = 50

interface SendLogRow {
  id: string
  send_type: string
  org_id: string | null
  recipient: string | null
  status: 'sent' | 'failed'
  error_message: string | null
  created_at: string
}

interface Props {
  channel: 'email' | 'whatsapp'
  onClose: () => void
}

export function TransactionalSendLogModal({ channel, onClose }: Props) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'sent' | 'failed'>('all')
  const [page, setPage] = useState(1)

  useEffect(() => { setPage(1) }, [statusFilter])

  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: SendLogRow[]; total: number }>({
    queryKey: ['admin-transactional-send-log', channel, statusFilter, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('transactional_send_log')
        .select('id, send_type, org_id, recipient, status, error_message, created_at', { count: 'exact' })
        .eq('channel', channel)
        .order('created_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (statusFilter !== 'all') q = q.eq('status', statusFilter)
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as SendLogRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  // Clamp reativo: se o filtro de status reduzir o total de resultados e a
  // pagina atual ficar fora do intervalo (ex. estava na pagina 3 e o novo
  // total so tem 1 pagina), volta pra ultima pagina valida -- mesmo padrao
  // de AdminAudit.tsx/AdminBlog.tsx (Tasks 1/2 deste bloco).
  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const orgIds = [...new Set(logs.map(l => l.org_id).filter((x): x is string => !!x))]
  const { data: orgs = [] } = useQuery({
    queryKey: ['transactional-send-log-orgs', orgIds.join(',')],
    queryFn: async () => {
      if (orgIds.length === 0) return []
      const { data, error } = await supabase.from('organizations').select('id, name').in('id', orgIds)
      if (error) throw error
      return (data ?? []) as { id: string; name: string }[]
    },
    enabled: orgIds.length > 0,
  })
  const orgMap = new Map(orgs.map(o => [o.id, o.name]))

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Envios {channel === 'email' ? 'de e-mail' : 'de WhatsApp'} transacionais</DialogTitle>
        </DialogHeader>

        <div className="flex items-center gap-2 mb-3">
          <CustomSelect
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as 'all' | 'sent' | 'failed')}
            options={[
              { value: 'all', label: 'Todos os status' },
              { value: 'sent', label: 'Enviados' },
              { value: 'failed', label: 'Falharam' },
            ]}
          />
        </div>

        {isLoading ? (
          <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : logs.length === 0 ? (
          <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <Warning size={20} className="text-amber-500" />
            Nenhum envio encontrado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 pr-2">Quando</th>
                  <th className="py-1.5 pr-2">Tipo</th>
                  <th className="py-1.5 pr-2">Organização</th>
                  <th className="py-1.5 pr-2">Destinatário</th>
                  <th className="py-1.5 pr-2">Status</th>
                  <th className="py-1.5">Motivo</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id} className="border-b border-border/50">
                    <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(l.created_at).toLocaleString('pt-BR')}</td>
                    <td className="py-1.5 pr-2">{l.send_type}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[140px]">{l.org_id ? (orgMap.get(l.org_id) ?? l.org_id) : '—'}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[160px]">{l.recipient ?? '—'}</td>
                    <td className="py-1.5 pr-2">
                      {l.status === 'sent' ? (
                        <span className="text-green-600">Enviado</span>
                      ) : (
                        <span className="text-red-500">Falhou</span>
                      )}
                    </td>
                    <td className="py-1.5 text-muted-foreground truncate max-w-[200px]">{l.error_message ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
        {isFetching && !isLoading && (
          <div className="pt-2 flex justify-center">
            <CircleNotch size={14} className="animate-spin text-muted-foreground/50" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
