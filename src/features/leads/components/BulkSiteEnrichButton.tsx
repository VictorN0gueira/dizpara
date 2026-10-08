import { useId, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CircleNotch, Globe } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { SITE_ENRICH_STATUS_KEY, useSiteEnrichStatus } from '@/shared/hooks/useSiteEnrichStatus'
import { requestSiteEnrichment } from '@/shared/lib/siteEnrichmentApi'
import { describeSiteEnrichResult } from '@/shared/lib/siteEnrichment'

// Botão "Enriquecer pelo site" da barra de ações em massa de /leads (migrations 605–607). Cada lead enfileirado gasta 1 da cota mensal da
// organização, então acima de CONFIRM_ABOVE pede confirmação (mesmo teto do "Enriquecer CNPJ"). Elegibilidade final, cota, permissão e
// limite de pedidos são do SERVIDOR; o contador do botão só conta quem tem site para não prometer o que não vai entrar.

const CONFIRM_ABOVE = 10

interface Props {
  leads: ReadonlyArray<{ id: string; website: string | null }>
  selected: ReadonlySet<string>
  /** Chamado depois do pedido (sucesso ou não): a tela recarrega a lista. */
  onDone: () => void
}

export function BulkSiteEnrichButton({ leads, selected, onDone }: Props) {
  const qc = useQueryClient()
  const { data: status } = useSiteEnrichStatus()
  const { confirm, dialog } = useAlertDialog()
  const [running, setRunning] = useState(false)
  const descriptionId = useId()

  if (!status?.enabled || !status.can_enrich) return null

  const eligibleIds = leads.filter((l) => selected.has(l.id) && !!l.website?.trim()).map((l) => l.id)

  async function run(ids: string[]) {
    setRunning(true)
    try {
      const result = await requestSiteEnrichment(ids)
      const outcome = describeSiteEnrichResult(result, ids.length)
      toast[outcome.kind](outcome.message)
      qc.invalidateQueries({ queryKey: [SITE_ENRICH_STATUS_KEY] })
      onDone()
    } finally {
      setRunning(false)
    }
  }

  function handleClick() {
    if (eligibleIds.length <= CONFIRM_ABOVE) {
      void run(eligibleIds)
      return
    }
    const quota = status?.quota_limit !== undefined ? ` (cota do mês: ${status.quota_used ?? 0} de ${status.quota_limit} usados)` : ''
    confirm({
      title: `Enriquecer ${eligibleIds.length} leads pelo site?`,
      description: `Cada lead lido gasta 1 da cota mensal da organização${quota}. O robô lê só as páginas públicas do site de cada lead (início e contato), respeitando o robots.txt, e leva alguns minutos.`,
      confirmLabel: 'Enriquecer',
      variant: 'default',
      onConfirm: () => { void run(eligibleIds) },
    })
  }

  // O custo e o motivo de estar desabilitado em TEXTO (aria-describedby): o `title` não é alcançado por teclado, toque nem leitor de tela.
  const description = eligibleIds.length > 0
    ? 'Lê o site público dos leads selecionados para achar e-mail e redes sociais. Cada lead gasta 1 da cota mensal de enriquecimento.'
    : 'Nenhum lead selecionado tem site cadastrado.'

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        disabled={running || eligibleIds.length === 0}
        aria-busy={running}
        aria-describedby={descriptionId}
        onClick={handleClick}
        title={description}
      >
        {running ? <CircleNotch size={13} className="animate-spin" /> : <Globe size={13} />}
        {running ? 'Enviando…' : `Enriquecer pelo site${eligibleIds.length > 0 ? ` (${eligibleIds.length})` : ''}`}
      </Button>
      <span id={descriptionId} className="sr-only">{description}</span>
      {dialog}
    </>
  )
}
