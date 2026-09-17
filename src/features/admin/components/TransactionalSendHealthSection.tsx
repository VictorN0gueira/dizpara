// Card 24h/7d clicável, reusado pros dois canais (email/whatsapp) --
// mesmo layout já usado em EmailHealthSection (AdminSystem.tsx), só
// parametrizado e com onClick abrindo o modal de detalhe.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { TransactionalSendLogModal } from './TransactionalSendLogModal'

const REFETCH_INTERVAL_MS = 30_000

// Contrato exato de admin_transactional_health() (migration 507).
interface TransactionalHealth {
  sent_24h: number
  failed_24h: number
  sent_7d: number
  failed_7d: number
}

function successRate(sent: number, failed: number): string {
  const total = sent + failed
  if (total === 0) return '—'
  return `${((sent / total) * 100).toFixed(1)}%`
}

interface Props {
  channel: 'email' | 'whatsapp'
}

export function TransactionalSendHealthSection({ channel }: Props) {
  const [modalOpen, setModalOpen] = useState(false)

  const { data, isLoading, isError } = useQuery<TransactionalHealth | null>({
    queryKey: ['admin-transactional-health', channel],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_transactional_health' as never, { p_channel: channel } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return (row ?? null) as TransactionalHealth | null
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar o envio transacional.
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className="grid grid-cols-2 gap-3 w-full text-left cursor-pointer hover:opacity-80 transition-opacity"
      >
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimas 24h</p>
          <p className="text-xl font-bold">{successRate(data.sent_24h, data.failed_24h)}</p>
          <p className="text-xs text-muted-foreground">{data.sent_24h} enviados · {data.failed_24h} falharam</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimos 7 dias</p>
          <p className="text-xl font-bold">{successRate(data.sent_7d, data.failed_7d)}</p>
          <p className="text-xs text-muted-foreground">{data.sent_7d} enviados · {data.failed_7d} falharam</p>
        </div>
      </button>
      {modalOpen && <TransactionalSendLogModal channel={channel} onClose={() => setModalOpen(false)} />}
    </>
  )
}
