import type { LeadStatus } from '@/shared/types/database'

// Config visual (label/cor) por status de lead. Consumida pela tela de Leads
// (linha da tabela, dropdown de filtro, seleção em lote) e pelo LeadRow —
// extraída pra cá pra evitar import circular entre Leads.tsx e LeadRow.tsx.
//
// NOTA (Riscos conhecidos do plano de melhorias): existe uma segunda config
// de cor por status (avatarBg, em LeadRow.tsx) que não foi unificada com esta
// de propósito — mexer nisso agora é fora do escopo cirúrgico da Fase 1.
export const statusConfig: Record<LeadStatus, { label: string; variant: 'default' | 'cyan' | 'success' | 'destructive' | 'secondary'; dot: string; bg: string; text: string }> = {
  novo: { label: 'Novo', variant: 'cyan', dot: 'bg-brand-cyan', bg: 'bg-brand-cyan/10', text: 'text-brand-cyan' },
  em_contato: { label: 'Em contato', variant: 'default', dot: 'bg-brand-blue', bg: 'bg-brand-blue/10', text: 'text-brand-blue' },
  qualificado: { label: 'Qualificado', variant: 'success', dot: 'bg-green-500', bg: 'bg-green-100 dark:bg-green-950/40', text: 'text-green-700 dark:text-green-400' },
  descartado: { label: 'Descartado', variant: 'destructive', dot: 'bg-red-500', bg: 'bg-red-100 dark:bg-red-950/40', text: 'text-red-700 dark:text-red-400' },
  vendido: { label: 'Vendido', variant: 'success', dot: 'bg-emerald-600', bg: 'bg-emerald-100 dark:bg-emerald-950/40', text: 'text-emerald-700 dark:text-emerald-400' },
}

export interface PipelineStageLookup {
  status: string
  label: string
}

type StatusConfigEntry = (typeof statusConfig)[LeadStatus]

const FALLBACK_STATUS_CONFIG: Omit<StatusConfigEntry, 'label'> = {
  variant: 'secondary',
  dot: 'bg-zinc-400',
  bg: 'bg-zinc-100 dark:bg-zinc-800/60',
  text: 'text-zinc-600 dark:text-zinc-300',
}

// Colunas de pipeline dinâmicas (migration 546/547): leads.status deixou de
// ser restrito aos 4 valores fixos acima -- `statusConfig[lead.status]`
// sozinho quebra (undefined.label) pra qualquer estágio customizado. Usar
// este resolvedor em vez de indexar statusConfig diretamente sempre que o
// status vier de um lead real (não de uma lista fixa de filtros).
// `stages`, quando fornecido (query ['pipeline-stages', orgId]), resolve o
// label real configurado pela org; sem ele, cai no próprio slug como label
// -- degradado mas nunca quebra a tela.
export function getStatusConfig(status: string, stages?: PipelineStageLookup[]): StatusConfigEntry {
  // Achado do review de TypeScript: o cast anterior (Record<string,
  // StatusConfigEntry>, sem Partial) declarava que QUALQUER string sempre
  // devolve uma entry real -- nunca undefined -- o que é falso (só 5 chaves
  // existem). Funcionava por acidente via truthiness de `if (known)`, sem
  // nenhuma garantia do compilador. Partial<Record<...>> torna `known`
  // `StatusConfigEntry | undefined` de verdade.
  const known = (statusConfig as Partial<Record<string, StatusConfigEntry>>)[status]
  if (known) return known
  const custom = stages?.find((s) => s.status === status)
  return { ...FALLBACK_STATUS_CONFIG, label: custom?.label ?? status }
}
