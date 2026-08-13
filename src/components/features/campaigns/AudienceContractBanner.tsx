// src/components/features/campaigns/AudienceContractBanner.tsx
//
// Deixa explícito se o público de uma campanha é DINÂMICO (reavaliado a cada
// disparo -- smart_list, groups) ou FIXO (congelado -- leads manuais,
// whatsapp_groups). Usado no Step 2 do wizard, no resumo do Step 3, e na
// página de detalhe da recorrência.

import { Sparkle, Lock } from '@phosphor-icons/react'

export type AudienceMode = 'smart_list' | 'groups' | 'leads' | 'whatsapp_groups'

interface AudienceContractBannerProps {
  mode: AudienceMode
  count: number
  groupCount?: number
  compact?: boolean
}

const COPY: Record<AudienceMode, (count: number, groupCount?: number) => { tone: 'dynamic' | 'fixed' | 'neutral'; label: string; text: string }> = {
  smart_list: (count) => ({
    tone: 'dynamic',
    label: 'Público dinâmico',
    text: `Esta Smart List é reavaliada a cada disparo. Leads que entrarem nos filtros depois serão incluídos automaticamente. Hoje: ${count} leads.`,
  }),
  groups: (count, groupCount) => ({
    tone: 'dynamic',
    label: 'Público dinâmico',
    text: `Os grupos são reavaliados a cada disparo. Leads adicionados ao grupo depois entram automaticamente. Hoje: ${count} leads em ${groupCount ?? 0} grupo(s).`,
  }),
  leads: (count) => ({
    tone: 'fixed',
    label: 'Público fixo',
    text: `Os mesmos ${count} leads vão receber em todos os disparos. Leads novos não entram sozinhos.`,
  }),
  whatsapp_groups: (count) => ({
    tone: 'neutral',
    label: 'Grupos fixos',
    text: `A mensagem vai pros mesmos ${count} grupo(s) a cada disparo (pro grupo, não pros participantes individualmente).`,
  }),
}

const TONE_CLASSES: Record<'dynamic' | 'fixed' | 'neutral', string> = {
  dynamic: 'border-cyan-500/30 bg-cyan-500/5 text-cyan-700 dark:text-cyan-300',
  fixed: 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300',
  neutral: 'border-border bg-muted/40 text-muted-foreground',
}

export function AudienceContractBanner({ mode, count, groupCount, compact = false }: AudienceContractBannerProps) {
  const { tone, label, text } = COPY[mode](count, groupCount)
  const Icon = tone === 'dynamic' ? Sparkle : Lock

  if (compact) {
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${TONE_CLASSES[tone]}`}>
        <Icon size={13} weight="fill" />
        {label} · {count}
      </span>
    )
  }

  return (
    <div className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm ${TONE_CLASSES[tone]}`}>
      <Icon size={18} weight="fill" className="mt-0.5 shrink-0" />
      <p>
        <strong>{label}</strong> — {text}
      </p>
    </div>
  )
}
