import type { PipelineStage } from './KanbanBoard'

// Fase 9 da auditoria: era duplicado byte-a-byte em Pipeline.tsx (DEFAULT_STAGES)
// e PipelineStagesSheet.tsx (DEFAULTS) — fonte única aqui, num arquivo próprio
// (não em KanbanBoard.tsx, que é um componente — exportar um valor de lá
// dispara o warning de react-refresh only-export-components).
// is_system/kind espelham o seed real de insert_default_pipeline_stages()
// (migration 546) -- 'vendido' não entra aqui de propósito (não é semeado
// automaticamente, ver comentário da migration).
export const DEFAULT_PIPELINE_STAGES: PipelineStage[] = [
  { status: 'novo',        label: 'Novo',        color: '#09C0E0', position: 0, is_system: true, kind: 'entrada' },
  { status: 'em_contato',  label: 'Em Contato',  color: '#008BFE', position: 1, is_system: true, kind: 'em_andamento' },
  { status: 'qualificado', label: 'Qualificado', color: '#22c55e', position: 2, is_system: true, kind: 'ganho' },
  { status: 'descartado',  label: 'Descartado',  color: '#a1a1aa', position: 3, is_system: true, kind: 'perda' },
]
