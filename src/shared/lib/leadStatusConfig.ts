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
}
