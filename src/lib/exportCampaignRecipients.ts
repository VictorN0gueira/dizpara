import type { RecipientStatus, RecipientErrorKind, CampaignChannel } from '@/types/database'

export interface ExportRecipient {
  leads: { name: string; email: string | null; phone: string | null; tags: string[] | null } | null
  status: RecipientStatus
  sent_at: string | null
  replied_at: string | null
  error_kind: RecipientErrorKind | null
  error_msg: string | null
  retry_count: number
  variant_index: number | null
}

const HEADERS = [
  'Nome', 'Contato', 'Status', 'Enviado em', 'Respondeu em',
  'Erro (tipo)', 'Erro (mensagem)', 'Tentativas', 'Abriu', 'Clicou',
  'Variante A/B', 'Tags',
]

const OPENED_STATUSES = new Set<RecipientStatus>(['abriu', 'clicou'])

// Previne CSV injection: campos que começam com =, +, -, @ seriam interpretados
// como fórmulas pelo Excel/Google Sheets se não forem prefixados com tab.
function sanitizeForExport(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `\t${v}` : v
}

function formatDate(v: string | null): string {
  return v ? new Date(v).toLocaleString('pt-BR') : ''
}

function formatVariant(index: number | null): string {
  return index != null ? String.fromCharCode(65 + index) : ''
}

/**
 * Monta o CSV completo (com BOM UTF-8, pronto para download) dos
 * destinatários de uma campanha. Cada linha é sanitizada contra CSV
 * injection e escapada com aspas duplas, mesmo padrão de Leads.tsx::exportCSV.
 */
export function buildRecipientsCsv(recipients: ExportRecipient[], channel: CampaignChannel): string {
  const rows = recipients.map(r => {
    const contact = channel === 'email' ? (r.leads?.email ?? '') : (r.leads?.phone ?? '')
    const abriu = OPENED_STATUSES.has(r.status) ? 'Sim' : 'Não'
    const clicou = r.status === 'clicou' ? 'Sim' : 'Não'
    const tags = r.leads?.tags?.map(sanitizeForExport).join('; ') ?? ''
    return [
      sanitizeForExport(r.leads?.name ?? 'Lead desconhecido'),
      sanitizeForExport(contact),
      r.status,
      formatDate(r.sent_at),
      formatDate(r.replied_at),
      r.error_kind ?? '',
      sanitizeForExport(r.error_msg ?? ''),
      String(r.retry_count),
      abriu,
      clicou,
      formatVariant(r.variant_index),
      tags,
    ]
  })

  const csvLines = [HEADERS, ...rows].map(row =>
    row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
  )
  return '﻿' + csvLines.join('\n')
}
