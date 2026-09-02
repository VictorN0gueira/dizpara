// Formato de cada entrada de leads.ai_notes (jsonb) — DEVE ficar em sincronia
// com AiNoteEntry em src/shared/types/database.ts (mesmo padrão de espelho já
// usado por interactive-types.ts <-> src/shared/lib/interactive/types.ts).
// Ver docs/superpowers/specs/2026-09-02-ai-notes-redesign-design.md.
export interface AiNoteEntry {
  data: string
  origem: 'perfil' | 'resposta_whatsapp' | 'gatilho' | 'legado'
  classificacao: string | null
  sentimento: 'positivo' | 'neutro' | 'negativo' | null
  confianca: number | null
  pontos_fortes: string[]
  pontos_atencao: string[]
  recomendacao: string | null
  altera_pipeline: boolean
  texto_legado: string | null
}

// Mapeamento fixo de classification (vocabulário varia por função) ->
// sentimento normalizado, usado pra colorir o badge no frontend.
const SENTIMENT_MAP: Record<string, 'positivo' | 'neutro' | 'negativo'> = {
  promissor: 'positivo', interessado: 'positivo', interesse: 'positivo',
  fraco: 'negativo', sem_interesse: 'negativo', negativo: 'negativo', bot: 'negativo', suspeito: 'negativo',
  neutro: 'neutro', duvida: 'neutro',
}

export function sentimentFor(classification: string): 'positivo' | 'neutro' | 'negativo' {
  return SENTIMENT_MAP[classification] ?? 'neutro'
}

// Corta a lista no teto documentado e descarta item que não seja string —
// a IA às vezes foge do formato pedido.
function sanitizeList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, max)
}

// Timestamp no formato usado pelas entradas — America/Sao_Paulo é sempre
// UTC-3 (Brasil não tem mais horário de verão desde 2019), mesma premissa
// que o antigo nowSaoPaulo() já assumia em 3 arquivos diferentes.
export function nowSaoPauloIso(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date())
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}-03:00`
}

export interface BuildAiNoteEntryInput {
  origem: AiNoteEntry['origem']
  classification: string
  confidence: number
  pontosFortesRaw: unknown
  pontosAtencaoRaw: unknown
  recomendacao: unknown
  alteraPipeline?: boolean
}

export function buildAiNoteEntry(input: BuildAiNoteEntryInput): AiNoteEntry {
  return {
    data: nowSaoPauloIso(),
    origem: input.origem,
    classificacao: input.classification,
    sentimento: sentimentFor(input.classification),
    confianca: input.confidence,
    pontos_fortes: sanitizeList(input.pontosFortesRaw, 4),
    pontos_atencao: sanitizeList(input.pontosAtencaoRaw, 3),
    recomendacao: typeof input.recomendacao === 'string' && input.recomendacao.trim() ? input.recomendacao : null,
    altera_pipeline: input.alteraPipeline ?? false,
    texto_legado: null,
  }
}

const MAX_AI_NOTE_ENTRIES = 10

// Usado por qualify-leads-manual e classify-lead-responses, que gravam
// ai_notes direto via UPDATE (1 chamada por lead nesses fluxos, sem
// concorrência real). trigger-processor usa a RPC append_lead_ai_note_atomic
// (Postgres) em vez desta função, porque reage a mensagens concorrentes e
// precisa de atomicidade de leitura-escrita no banco (migration 411).
export function appendAiNote(existing: AiNoteEntry[] | null | undefined, entry: AiNoteEntry): AiNoteEntry[] {
  const entries = existing ?? []
  return [...entries, entry].slice(-MAX_AI_NOTE_ENTRIES)
}
