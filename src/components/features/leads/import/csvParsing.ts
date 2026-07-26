// Parsing de CSV compartilhado pelos dois modais de import (arquivo local e
// Google Sheets) — extraído de Leads.tsx (Fase 1.2 do plano de melhorias),
// comportamento idêntico, só movido pra arquivo próprio.

// ── CSV column aliases (case-insensitive) ──────────────────────────────────
export const COL_MAP: Record<string, keyof CsvRow> = {
  nome: 'name', name: 'name',
  email: 'email', 'e-mail': 'email',
  telefone: 'phone', phone: 'phone', tel: 'phone', fone: 'phone',
  categoria: 'category', category: 'category',
  endereço: 'address', endereco: 'address', address: 'address',
  cidade: 'city', city: 'city',
  estado: 'state', state: 'state', uf: 'state',
  website: 'website', site: 'website', url: 'website',
  avaliação: 'rating', avaliacao: 'rating', rating: 'rating',
  status: 'status',
  tags: 'tags',
}

export interface CsvRow {
  name: string; email: string; phone: string; category: string
  address: string; city: string; state: string; website: string
  rating: string; status: string; tags: string
}

export const MAX_CSV_ROWS = 5_000

// Detecta automaticamente o delimitador da primeira linha do CSV.
// Conta ocorrências de ',', ';' e '\t' fora de aspas e usa o mais frequente.
export function detectDelimiter(firstLine: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 }
  let inQ = false
  for (const c of firstLine) {
    if (c === '"') { inQ = !inQ; continue }
    if (!inQ && c in counts) counts[c]++
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  return best[1] > 0 ? best[0] : ','
}

export function parseCSV(text: string): { rows: CsvRow[]; delimiter: string } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  if (lines.length < 2) return { rows: [], delimiter: ',' }
  // Limite de linhas para evitar DoS e esgotar cota do plano acidentalmente
  if (lines.length - 1 > MAX_CSV_ROWS) {
    throw new Error(`O arquivo tem mais de ${MAX_CSV_ROWS.toLocaleString('pt-BR')} linhas. Divida em arquivos menores.`)
  }

  const delimiter = detectDelimiter(lines[0])

  function splitLine(line: string): string[] {
    const result: string[] = []
    let cur = ''; let inQ = false
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (c === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i++ } else inQ = !inQ }
      else if (c === delimiter && !inQ) { result.push(cur.trim()); cur = '' }
      else cur += c
    }
    result.push(cur.trim())
    return result
  }

  const headers = splitLine(lines[0]).map(h => h.toLowerCase().replace(/[^a-záéíóúâêîôûãõç\-_]/g, '').trim())
  const colKeys = headers.map(h => COL_MAP[h] ?? null)

  // Sanitiza células contra CSV injection (fórmulas Excel/Sheets)
  const sanitizeCell = (v: string) =>
    /^[=+\-@\t\r]/.test(v) ? `'${v}` : v

  const rows = lines.slice(1).filter(l => l.trim()).map(line => {
    const cells = splitLine(line).map(sanitizeCell)
    const row: CsvRow = { name: '', email: '', phone: '', category: '', address: '', city: '', state: '', website: '', rating: '', status: '', tags: '' }
    colKeys.forEach((key, i) => { if (key && cells[i] !== undefined) row[key] = cells[i] })
    return row
  }).filter(r => r.name.trim())
  return { rows, delimiter }
}

// ── Modelo de CSV pra download ──────────────────────────────────────────────
const CSV_TEMPLATE_ROWS = [
  ['nome', 'email', 'telefone', 'categoria', 'endereço', 'cidade', 'estado', 'website', 'avaliação', 'status', 'tags'],
  ['João Silva', 'joao@email.com', '11999999999', 'Restaurante', 'Rua das Flores 123', 'São Paulo', 'SP', 'www.site.com.br', '4.5', 'novo', 'cliente;vip'],
  ['Maria Santos', 'maria@email.com', '21988888888', 'Loja', 'Av. Principal 456', 'Rio de Janeiro', 'RJ', '', '5', 'em_contato', ''],
]

export function downloadCsvTemplate() {
  const csv = '﻿' + CSV_TEMPLATE_ROWS.map(r =>
    r.map(cell => (cell.includes(',') || cell.includes('"') ? `"${cell.replace(/"/g, '""')}"` : cell)).join(',')
  ).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
  a.download = 'modelo-leads-dizpara.csv'
  a.click()
  URL.revokeObjectURL(a.href)
}
