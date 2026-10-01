// src/components/features/campaigns/RecurrenceQuotaForecast.tsx
//
// Mostra o CUSTO de cota de WhatsApp de uma recorrência ANTES de salvar,
// com a conta explícita (não só o veredito). Calcula os thresholds direto
// de whatsappCampaignsRemaining/effectiveWhatsappCampaignLimit -- NÃO usa
// isNearWhatsappCampaignLimit/isOverWhatsappCampaignLimit do OrgContext pra
// este cálculo específico de "a recorrência que estou criando vai caber",
// que é sobre custo futuro, não sobre o estado atual da org.

import { Link } from 'react-router-dom'
import { estimateOccurrencesPerCycle, type RecurrenceRule } from '@/shared/lib/recurrence'

interface RecurrenceQuotaForecastProps {
  rule: RecurrenceRule
  channel: 'email' | 'whatsapp'
  whatsappCampaignsRemaining: number
  effectiveWhatsappCampaignLimit: number
}

export function RecurrenceQuotaForecast({
  rule,
  channel,
  whatsappCampaignsRemaining,
  effectiveWhatsappCampaignLimit,
}: RecurrenceQuotaForecastProps) {
  if (channel === 'email') {
    return (
      <div className="rounded-xl border border-emerald-500\30 bg-emerald-500\5 px-3.5 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
        Campanhas de e-mail não consomem cota.
      </div>
    )
  }

  const perCycle = estimateOccurrencesPerCycle(rule)
  const impossible = effectiveWhatsappCampaignLimit === 0 || perCycle > whatsappCampaignsRemaining
  const tight = !impossible && perCycle > whatsappCampaignsRemaining * 0.5

  const tone = impossible ? 'destructive' : tight ? 'amber' : 'blue'
  const toneClasses = {
    destructive: 'border-destructive/30 bg-destructive/5 text-destructive',
    amber: 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300',
    blue: 'border-blue-500/30 bg-blue-500/5 text-blue-700 dark:text-blue-300',
  }[tone]

  return (
    <div className={`rounded-xl border px-3.5 py-2.5 text-sm ${toneClasses}`}>
      {effectiveWhatsappCampaignLimit === 0 ? (
        <p>
          Seu plano não inclui campanhas de WhatsApp. Recorrências de WhatsApp exigem upgrade de plano.{' '}
          <Link to="/billing" className="underline font-medium">Ver planos</Link>
        </p>
      ) : (
        <>
          <p>
            ~{perCycle} ocorrências por ciclo × 1 campanha = {perCycle} de {effectiveWhatsappCampaignLimit}
          </p>
          <p className="mt-0.5 opacity-80">
            Restam {whatsappCampaignsRemaining} campanhas de WhatsApp neste ciclo.
          </p>
          {impossible && (
            <p className="mt-1.5 font-medium">
              Essa recorrência ultrapassa sua cota disponível. Reduza a frequência ou faça upgrade.{' '}
              <Link to="/billing" className="underline">Ver planos</Link>
            </p>
          )}
          {tight && (
            <p className="mt-1.5">
              Isso consome mais da metade da sua cota. Considere uma frequência menor ou faça upgrade.{' '}
              <Link to="/billing" className="underline">Ver planos</Link>
            </p>
          )}
        </>
      )}
    </div>
  )
}
