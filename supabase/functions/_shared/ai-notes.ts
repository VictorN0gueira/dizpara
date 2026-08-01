// Fase 9.3 (Ultimate Code Review, ALTO): classify-lead-responses e
// qualify-leads-manual anexavam uma linha nova a `leads.ai_notes` a cada
// classificação, sem limite — reclassificar o mesmo lead repetidamente
// (manual ou por reexecução acidental) faz o campo crescer pra sempre, sem
// nenhum teto. Mantém só as N entradas mais recentes.
const MAX_AI_NOTE_ENTRIES = 10

export function appendAiNote(existing: string | null | undefined, newNote: string): string {
  const trimmed = (existing ?? '').trim()
  const entries = trimmed ? trimmed.split('\n') : []
  entries.push(newNote)
  return entries.slice(-MAX_AI_NOTE_ENTRIES).join('\n')
}
