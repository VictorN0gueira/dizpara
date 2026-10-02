// Estrutura dos textos fixos da referência (Visão geral, Autenticação, Limites...).
// São DADOS tipados, não JSX: o renderizador (components/reference/DocBlocks.tsx)
// transforma cada bloco em elementos React, sempre como texto escapado -- nenhum
// HTML cru passa por aqui. Marcação inline aceita: `código` e **negrito**.

export type DocTone = 'info' | 'tip' | 'warning' | 'danger'

export type DocCodeLanguage = 'bash' | 'json' | 'http' | 'javascript' | 'python' | 'php' | 'text'

export type DocBlock =
  | { type: 'p'; text: string }
  | { type: 'h3'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'steps'; items: string[] }
  | { type: 'code'; language: DocCodeLanguage; code: string; title?: string }
  | { type: 'callout'; tone: DocTone; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'tabs'; tabs: Array<{ label: string; blocks: DocBlock[] }> }

export interface DocSection {
  /** Âncora estável e única, também usada na busca e na navegação. */
  id: string
  title: string
  /** Uma linha, mostrada no resultado da busca. */
  summary: string
  /** Termos extras que a busca deve casar (sem acento/caixa). */
  keywords: string[]
  blocks: DocBlock[]
}
