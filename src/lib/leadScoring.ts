// Lead Scoring — helpers de UI. A lógica de cálculo do score vive no banco
// (RPC calculate_lead_score, migration 030). Aqui só traduzimos o número
// e os fatores pra apresentação.

export type ScoreTier = 'hot' | 'warm' | 'cold' | 'unknown'

/** Faixa do score → tier. 71+ quente, 41-70 morno, 0-40 frio. */
export function scoreTier(score: number | null | undefined): ScoreTier {
  if (score == null) return 'unknown'
  if (score >= 71) return 'hot'
  if (score >= 41) return 'warm'
  return 'cold'
}

export interface TierMeta {
  label: string
  emoji: string
  /** classes Tailwind: texto + fundo + borda */
  text: string
  bg: string
  border: string
  /** cor da barrinha de progresso */
  bar: string
}

export const TIER_META: Record<ScoreTier, TierMeta> = {
  hot: {
    label: 'Quente', emoji: '🔥',
    text: 'text-emerald-700 dark:text-emerald-400',
    bg: 'bg-emerald-100 dark:bg-emerald-950/40',
    border: 'border-emerald-300 dark:border-emerald-800',
    bar: 'bg-emerald-500',
  },
  warm: {
    label: 'Morno', emoji: '☀️',
    text: 'text-amber-700 dark:text-amber-400',
    bg: 'bg-amber-100 dark:bg-amber-950/40',
    border: 'border-amber-300 dark:border-amber-800',
    bar: 'bg-amber-500',
  },
  cold: {
    label: 'Frio', emoji: '❄️',
    text: 'text-sky-700 dark:text-sky-400',
    bg: 'bg-sky-100 dark:bg-sky-950/40',
    border: 'border-sky-300 dark:border-sky-800',
    bar: 'bg-sky-500',
  },
  unknown: {
    label: 'Sem score', emoji: '·',
    text: 'text-zinc-500 dark:text-zinc-400',
    bg: 'bg-zinc-100 dark:bg-zinc-800/60',
    border: 'border-zinc-200 dark:border-zinc-800',
    bar: 'bg-zinc-400',
  },
}

/** Texto amigável de cada fator (key vinda do score_factors jsonb).
 *
 * Achado real (relatado pelo usuário, 2026-08-01): a migration 396 (Fase
 * 13 desta auditoria) reescreveu calculate_lead_score/increment_lead_score
 * com um vocabulário de fatores NOVO (rating_alto/rating_baixo no lugar de
 * rating_excellent/rating_good/..., category_keyword no lugar de
 * category_match, + os fatores comportamentais email_opened/email_clicked/
 * email_unsubscribed/whatsapp_replied/botao_interessado, que antes da 396
 * nunca eram gravados em score_factors) — sem atualizar este mapa, o
 * usuário via a KEY crua ("rating_alto") em vez do texto amigável. As keys
 * antigas ficam mantidas porque score_factors é um array que acumula ao
 * longo do tempo — leads pontuados antes da 396 ainda têm entradas no
 * formato antigo.
 */
export const FACTOR_LABELS: Record<string, string> = {
  rating_alto:      'Avaliação Google alta (4.5+)',
  rating_baixo:     'Avaliação Google baixa (abaixo de 3.0)',
  rating_excellent: 'Avaliação Google 4.5+',
  rating_good:      'Avaliação Google 4.0–4.4',
  rating_average:   'Avaliação Google 3.0–3.9',
  rating_low:       'Avaliação Google abaixo de 3.0',
  category_keyword: 'Categoria estratégica',
  category_match:   'Categoria estratégica',
  priority_tag:     'Tag de prioridade',
  name_generic:     'Nome genérico',
  no_contact:       'Sem e-mail nem telefone',
  has_email:        'Tem e-mail',
  email_manual:     'E-mail adicionado manualmente',
  email_rdap:       'E-mail obtido do domínio',
  has_phone:        'Tem telefone',
  website_br:       'Site com domínio .br próprio',
  website_other:    'Tem site',
  has_photo:        'Tem foto de perfil',
  address_complete: 'Endereço completo',
  has_cnpj:         'CNPJ verificado',
  email_opened:        'Abriu um e-mail',
  email_clicked:        'Clicou em um link do e-mail',
  email_unsubscribed:   'Cancelou inscrição de e-mail',
  whatsapp_replied:     'Respondeu no WhatsApp',
  botao_interessado:    'Clicou em "Tenho interesse"',
}

/** Ícone (emoji) de cada fator, pro breakdown visual. */
export const FACTOR_EMOJI: Record<string, string> = {
  rating_alto: '⭐', rating_baixo: '⭐',
  rating_excellent: '⭐', rating_good: '⭐', rating_average: '⭐', rating_low: '⭐',
  category_keyword: '🎯', category_match: '🎯',
  priority_tag: '⚡',
  name_generic: '⚠️',
  no_contact: '🚫',
  has_email: '📧', email_manual: '✍️', email_rdap: '🌐',
  has_phone: '📞',
  website_br: '🇧🇷', website_other: '🌍',
  has_photo: '📷',
  address_complete: '📍',
  has_cnpj: '🏢',
  email_opened: '📬', email_clicked: '👆', email_unsubscribed: '🔕',
  whatsapp_replied: '💬', botao_interessado: '🙋',
}

export function factorLabel(key: string): string {
  return FACTOR_LABELS[key] ?? key
}

export function factorEmoji(key: string): string {
  return FACTOR_EMOJI[key] ?? '•'
}
