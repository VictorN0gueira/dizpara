import type { PipelineStage } from './KanbanBoard'

// Fase 9 da auditoria: era duplicado byte-a-byte em Pipeline.tsx (DEFAULT_STAGES)
// e PipelineStagesSheet.tsx (DEFAULTS) — fonte única aqui, num arquivo próprio
// (não em KanbanBoard.tsx, que é um componente — exportar um valor de lá
// dispara o warning de react-refresh only-export-components).
export const DEFAULT_PIPELINE_STAGES: PipelineStage[] = [
  { status: 'novo',        label: 'Novo',        color: '#09C0E0', position: 0 },
  { status: 'em_contato',  label: 'Em Contato',  color: '#008BFE', position: 1 },
  { status: 'qualificado', label: 'Qualificado', color: '#22c55e', position: 2 },
  { status: 'descartado',  label: 'Descartado',  color: '#a1a1aa', position: 3 },
]
