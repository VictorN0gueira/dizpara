import type { AiNoteEntry } from '@/shared/types/database'

export type BadgeSentiment = 'positivo' | 'neutro' | 'negativo'

export interface AiBadgeMeta {
  sentiment: BadgeSentiment
  tooltip: string
}

// Resolve o selo de IA do Kanban a partir da entrada mais recente de
// ai_notes — aparece sempre que há pelo menos uma avaliação, mesmo que não
// tenha virado tag (o corte de confiança de 75% só decide se uma TAG é
// gravada, não afeta isto). Ver docs/superpowers/specs/2026-09-02-ai-honesty-kanban-design.md.
export function resolveAiBadgeMeta(aiNotes: AiNoteEntry[] | null | undefined): AiBadgeMeta | null {
  if (!aiNotes || aiNotes.length === 0) return null
  const latest = aiNotes[aiNotes.length - 1]

  if (latest.origem === 'legado') {
    return {
      sentiment: 'neutro',
      tooltip: (latest.texto_legado ?? 'Avaliação anterior ao redesenho').slice(0, 200),
    }
  }

  return {
    sentiment: latest.sentimento ?? 'neutro',
    tooltip: (latest.recomendacao ?? 'Avaliado pela IA').slice(0, 200),
  }
}
