import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle, XCircle, Question, ArrowClockwise, ShieldWarning } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'

interface Props {
  leadIds: string[]
  instanceId: string | null
  orgId: string
}

interface ValidationSummary {
  valid: number
  invalid: number
  unchecked: number
}

export function CampaignContactHealth({ leadIds, instanceId, orgId }: Props) {
  const qc = useQueryClient()
  const [isVerifying, setIsVerifying] = useState(false)
  const [unavailable, setUnavailable] = useState(false)

  // Busca contagem atual de validação dos leads selecionados
  const idsKey = [...leadIds].sort().join(',')
  const { data: summary, isLoading } = useQuery<ValidationSummary>({
    queryKey: ['contact-health', orgId, idsKey],
    queryFn: async () => {
      if (leadIds.length === 0) return { valid: 0, invalid: 0, unchecked: 0 }

      const CHUNK = 500
      let valid = 0, invalid = 0, unchecked = 0

      for (let i = 0; i < leadIds.length; i += CHUNK) {
        const chunk = leadIds.slice(i, i + CHUNK)
        // Cast: migration 176 adicionou whatsapp_valid mas tipos gerados ainda não foram atualizados
        const { data: rawRows } = await (
          supabase
            .from('leads')
            .select('whatsapp_valid')
            .in('id', chunk)
            .eq('org_id', orgId)
        ) as unknown as { data: { whatsapp_valid: boolean | null }[] | null }

        for (const row of rawRows ?? []) {
          if (row.whatsapp_valid === true)  valid++
          else if (row.whatsapp_valid === false) invalid++
          else unchecked++
        }
      }
      return { valid, invalid, unchecked }
    },
    enabled: leadIds.length > 0 && !!orgId,
    staleTime: 10_000,
  })

  async function handleVerify() {
    if (!instanceId || isVerifying) return
    setIsVerifying(true)
    setUnavailable(false)

    const BATCH = 100
    let anyUnavailable = false

    for (let i = 0; i < leadIds.length; i += BATCH) {
      const batch = leadIds.slice(i, i + BATCH)
      try {
        const { data: { session } } = await supabase.auth.getSession()
        const res = await fetch(
          `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/validate-whatsapp-numbers`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session?.access_token ?? ''}`,
            },
            body: JSON.stringify({ instance_id: instanceId, lead_ids: batch }),
          },
        )
        const json = await res.json()
        if (json?.error === 'validation_unavailable') {
          if (json?.debug) console.error('[CampaignContactHealth] Evolution API error:', json.debug)
          anyUnavailable = true
          break
        }
      } catch {
        anyUnavailable = true
        break
      }
    }

    if (anyUnavailable) setUnavailable(true)
    await qc.invalidateQueries({ queryKey: ['contact-health', orgId] })
    setIsVerifying(false)
  }

  if (leadIds.length === 0 || !orgId) return null

  const total = leadIds.length
  const s = summary ?? { valid: 0, invalid: 0, unchecked: total }
  const checkedPct = total > 0
    ? Math.round(((s.valid + s.invalid) / total) * 100)
    : 0

  return (
    <div className="rounded-xl border border-border/60 bg-muted/30 p-3 mt-2">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5">
          <ShieldWarning size={15} className="text-amber-500 flex-shrink-0" weight="duotone" />
          <span className="text-xs font-semibold text-foreground">Saúde dos contatos</span>
        </div>
        {!unavailable && (
          <button
            type="button"
            onClick={handleVerify}
            disabled={isVerifying || !instanceId}
            className="flex items-center gap-1 text-[10px] font-semibold text-primary hover:text-primary/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <ArrowClockwise size={11} className={isVerifying ? 'animate-spin' : ''} />
            {isVerifying ? 'Verificando...' : 'Verificar agora'}
          </button>
        )}
      </div>

      {unavailable ? (
        <p className="text-[11px] text-muted-foreground">
          Validação indisponível nesta versão da Evolution API. Os disparos continuam normalmente.
        </p>
      ) : isLoading ? (
        <div className="flex gap-3">
          {[1, 2, 3].map(i => (
            <div key={i} className="h-4 w-20 bg-muted rounded animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <span className="flex items-center gap-1 text-[11px] text-green-600 dark:text-green-400">
              <CheckCircle size={12} weight="fill" />
              <strong>{s.valid}</strong> válidos
            </span>
            <span className="flex items-center gap-1 text-[11px] text-red-500">
              <XCircle size={12} weight="fill" />
              <strong>{s.invalid}</strong> inválidos
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <Question size={12} weight="fill" />
              <strong>{s.unchecked}</strong> não verificados
            </span>
          </div>

          {checkedPct > 0 && s.invalid > 0 && (
            <p className="text-[10px] text-muted-foreground mt-1.5 leading-tight">
              {s.invalid} número{s.invalid !== 1 ? 's' : ''} inválido{s.invalid !== 1 ? 's' : ''} será{s.invalid !== 1 ? 'o' : ''} pulado{s.invalid !== 1 ? 's' : ''} automaticamente no envio.
            </p>
          )}

          {s.unchecked > 0 && !instanceId && (
            <p className="text-[10px] text-muted-foreground mt-1.5 leading-tight">
              Selecione uma instância WhatsApp no passo anterior para verificar os números.
            </p>
          )}
        </>
      )}
    </div>
  )
}
