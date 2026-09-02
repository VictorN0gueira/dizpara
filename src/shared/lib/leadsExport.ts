import type { DbLead } from '@/shared/types/database'

// Extraído de Leads.tsx::exportCSV (Fase 1.2 do plano de melhorias) —
// comportamento idêntico, só movido pra arquivo próprio. Espelha
// src/shared/lib/exportCampaignRecipients.ts, a versão canônica já à prova de CSV
// injection.

const HEADERS = [
  'Nome', 'Email', 'Telefone', 'Categoria',
  'Endereço', 'Cidade', 'Estado', 'Website',
  'Avaliação', 'Status', 'Tags', 'Fonte',
]

// Previne CSV injection: campos que começam com =, +, -, @ seriam interpretados
// como fórmulas pelo Excel/Google Sheets se não forem prefixados com tab.
function sanitizeForExport(v: string): string {
  const s = String(v)
  return /^[=+\-@\t\r]/.test(s) ? `\t${s}` : s
}

/** Monta o CSV completo (com BOM UTF-8, pronto para download) dos leads. */
export function buildLeadsCsv(leads: DbLead[]): string {
  const rows = leads.map(l => [
    sanitizeForExport(l.name),
    sanitizeForExport(l.email ?? ''),
    sanitizeForExport(l.phone ?? ''),
    sanitizeForExport(l.category ?? ''),
    sanitizeForExport(l.address ?? ''),
    sanitizeForExport(l.city ?? ''),
    sanitizeForExport(l.state ?? ''),
    sanitizeForExport(l.website ?? ''),
    l.rating != null ? l.rating.toString() : '',
    l.status,
    sanitizeForExport(l.tags?.join('; ') ?? ''),
    sanitizeForExport(l.source ?? ''),
  ])

  const csvLines = [HEADERS, ...rows].map(r =>
    r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
  )
  return '﻿' + csvLines.join('\n') // BOM for Excel UTF-8
}

/** Dispara o download do CSV de leads no navegador (cria e revoga um Blob URL). */
export function downloadLeadsCsv(leads: DbLead[]): void {
  const csv = buildLeadsCsv(leads)
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
