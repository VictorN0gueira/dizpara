import { useState } from 'react'
import type { AiNoteEntry } from '@/shared/types/database'
import { cn } from '@/shared/lib/utils'

export const SENTIMENT_META: Record<'positivo' | 'neutro' | 'negativo', {
  emoji: string; text: string; bg: string; border: string
}> = {
  positivo: {
    emoji: '🟢',
    text: 'text-emerald-700 dark:text-emerald-400',
    bg: 'bg-emerald-100 dark:bg-emerald-950/40',
    border: 'border-emerald-300 dark:border-emerald-800',
  },
  neutro: {
    emoji: '⚪',
    text: 'text-slate-700 dark:text-slate-400',
    bg: 'bg-slate-100 dark:bg-slate-800/40',
    border: 'border-slate-300 dark:border-slate-700',
  },
  negativo: {
    emoji: '🔴',
    text: 'text-red-700 dark:text-red-400',
    bg: 'bg-red-100 dark:bg-red-950/40',
    border: 'border-red-300 dark:border-red-800',
  },
}

function formatEntryDate(iso: string): string {
  // Postgres to_char(...,'OF') grava offset de fuso sem minutos/dois-pontos
  // quando é redondo (ex: "+00" em vez de "+00:00") — formato que o parser
  // de Date do JS rejeita silenciosamente (retorna Invalid Date sem lançar
  // exceção). Normaliza antes de parsear; entradas novas (nowSaoPauloIso())
  // já vêm no formato completo e não são afetadas.
  const normalized = /[+-]\d{2}$/.test(iso) ? `${iso}:00` : iso
  const date = new Date(normalized)
  if (isNaN(date.getTime())) return iso
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

interface AiNoteCardProps {
  entry: AiNoteEntry
  defaultExpanded?: boolean
}

/**
 * Card de uma qualificação de IA (leads.ai_notes). Entradas "legado" (do
 * formato antigo, texto plano) renderizam simplificado, sem badge colorido.
 */
export function AiNoteCard({ entry, defaultExpanded = false }: AiNoteCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)

  if (entry.origem === 'legado') {
    return (
      <div className="w-full text-sm px-3 py-2 rounded-lg border bg-muted/30">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            Anotação anterior ao redesenho
          </span>
          <span className="text-[11px] text-muted-foreground shrink-0">{formatEntryDate(entry.data)}</span>
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words">{entry.texto_legado}</p>
      </div>
    )
  }

  const meta = SENTIMENT_META[entry.sentimento ?? 'neutro']

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className={cn('w-full flex items-center gap-2 flex-wrap text-left px-3 py-1.5 rounded-lg border text-xs', meta.bg, meta.border)}
      >
        <span aria-hidden="true">{meta.emoji}</span>
        <span className={cn('font-semibold capitalize break-words', meta.text)}>{entry.classificacao}</span>
        <span className="text-muted-foreground">{formatEntryDate(entry.data)}</span>
      </button>
    )
  }

  return (
    <div className={cn('w-full text-sm px-3 py-2.5 rounded-lg border space-y-2', meta.bg, meta.border)}>
      <div className="flex items-center gap-2 flex-wrap justify-between">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span aria-hidden="true">{meta.emoji}</span>
          <span className={cn('font-semibold capitalize break-words', meta.text)}>{entry.classificacao}</span>
          {entry.confianca != null && (
            <span className="text-muted-foreground">· {Math.round(entry.confianca * 100)}%</span>
          )}
        </div>
        <span className="text-[11px] text-muted-foreground shrink-0">{formatEntryDate(entry.data)}</span>
      </div>

      {entry.pontos_fortes.length > 0 && (
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground mb-0.5">Pontos fortes</p>
          <ul className="space-y-0.5">
            {entry.pontos_fortes.map((item, i) => (
              <li key={i} className="flex gap-1.5 break-words">
                <span className="text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true">✓</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {entry.pontos_atencao.length > 0 && (
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground mb-0.5">Pontos de atenção</p>
          <ul className="space-y-0.5">
            {entry.pontos_atencao.map((item, i) => (
              <li key={i} className="flex gap-1.5 break-words">
                <span className="text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true">⚠</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {entry.recomendacao && (
        <div className="border-l-2 border-primary/50 pl-2 py-0.5 bg-muted/20 break-words">
          <span className="font-semibold">Recomendação: </span>
          {entry.recomendacao}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        {entry.altera_pipeline ? '🔀 Moveu o lead no funil' : 'Não altera o status do pipeline — decisão humana.'}
      </p>
    </div>
  )
}
