import { supabase } from '@/lib/supabase'
import type { LeadStatus } from '@/types/database'
import type { CsvRow } from './csvParsing'

// Extraído de Leads.tsx (Fase 1.2 do plano de melhorias) — antes esse loop de
// upsert em lotes de 50 estava duplicado VERBATIM entre CsvImportModal e
// GoogleSheetsImportModal (~55 linhas cada). Fonte única agora.
const BATCH = 50

export interface ImportResult {
  inserted: number
  skipped: number
}

/** Importa linhas já parseadas (CSV local ou Google Sheets) em lotes de 50. */
export async function importLeadsBatch(rows: CsvRow[], orgId: string): Promise<ImportResult> {
  let inserted = 0
  let skipped = 0

  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH).map(r => ({
      org_id: orgId,
      name: r.name.trim(),
      email: r.email.trim() || null,
      phone: r.phone.trim() || null,
      category: r.category.trim() || null,
      address: r.address.trim() || null,
      city: r.city.trim() || null,
      state: r.state.trim().toUpperCase().slice(0, 2) || null,
      website: r.website.trim() || null,
      rating: r.rating && !isNaN(Number(r.rating)) ? Number(r.rating) : null,
      status: (['novo', 'em_contato', 'qualificado', 'descartado'].includes(r.status) ? r.status : 'novo') as LeadStatus,
      tags: r.tags ? r.tags.split(';').map(t => t.trim()).filter(Boolean) : [],
      source: 'csv' as const,
      // source_id com email ou telefone normalizado como chave de dedup.
      // Sem identificador único, source_id=null faz upsert nunca colidir e cria duplicatas.
      source_id: (() => {
        const e = r.email.trim().toLowerCase()
        const p = r.phone.replace(/\D/g, '')
        // Usar email apenas se válido (evita emails inválidos como source_id)
        if (e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return e
        return p || null
      })(),
      custom_fields: {},
    }))

    const { data, error } = await supabase
      .from('leads')
      .upsert(batch, { onConflict: 'org_id,source,source_id', ignoreDuplicates: true })
      .select('id')

    if (error) {
      // Fallback: insert individualmente para registrar o que passou/falhou
      for (const row of batch) {
        const { error: e2 } = await supabase.from('leads').insert(row)
        if (e2) skipped++; else inserted++
      }
    } else {
      inserted += (data?.length ?? batch.length)
      skipped += batch.length - (data?.length ?? batch.length)
    }
  }

  return { inserted, skipped }
}
