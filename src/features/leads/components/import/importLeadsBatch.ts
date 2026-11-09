import { supabase } from '@/shared/lib/supabase'
import type { LeadStatus } from '@/shared/types/database'
import { normalizeWebsiteInput } from '@/shared/lib/safeUrl'
import type { CsvRow } from './csvParsing'

// Extraído de Leads.tsx (Fase 1.2 do plano de melhorias) — antes esse loop de
// upsert em lotes de 50 estava duplicado VERBATIM entre CsvImportModal e
// GoogleSheetsImportModal (~55 linhas cada). Fonte única agora.
const BATCH = 50

export interface ImportResult {
  inserted: number
  skipped: number
}

// Fase 8.5 — mesma normalização usada em find_existing_duplicate_keys
// (migration 303) e find_duplicate_leads (migration 291). Precisa ser
// idêntica à do SQL pra comparação funcionar.
function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '')
}
function normalizeDomain(website: string): string {
  return website.toLowerCase().replace(/^https?:\/\/(www\.)?|\/.*$/g, '')
}
// O site que vai ao banco é o NORMALIZADO (ganha https:// quando falta), e o domínio da deduplicação tem de sair desse mesmo valor: o SQL
// (find_existing_duplicate_keys, migration 492) tira `^https?://(www\.)?` do que está guardado, então `www.loja.com.br` cru daria o domínio
// `www.loja.com.br` aqui e `loja.com.br` lá, e a reimportação do mesmo CSV duplicaria o lead.
function siteOf(r: CsvRow): string | null {
  return normalizeWebsiteInput(r.website)
}

/** Importa linhas já parseadas (CSV local ou Google Sheets) em lotes de 50. */
export async function importLeadsBatch(rows: CsvRow[], orgId: string): Promise<ImportResult> {
  let inserted = 0
  let skipped = 0

  for (let i = 0; i < rows.length; i += BATCH) {
    const rawBatch = rows.slice(i, i + BATCH)

    // Fase 8.5 — bloqueia duplicado na entrada por telefone/domínio EXATO
    // contra leads já existentes na org (mesma certeza de source_id, só
    // olhando os dois campos juntos). Nunca usa a similaridade fuzzy de
    // nome+cidade aqui — essa fica só na revisão manual ("Detectar
    // duplicados"), onde um falso positivo não apaga nada sem o humano ver.
    const phones = [...new Set(rawBatch.map(r => normalizePhone(r.phone)).filter(Boolean))]
    const domains = [...new Set(rawBatch.map(r => normalizeDomain(siteOf(r) ?? '')).filter(Boolean))]
    let dupPhones = new Set<string>()
    let dupDomains = new Set<string>()
    if (phones.length > 0 || domains.length > 0) {
      // org_id não é mais passado — a RPC deriva de my_org_id() internamente
      // (Fase 0.2 da auditoria, migration 311: evitava vazamento cross-tenant
      // caso alguém adulterasse o org_id enviado pelo client).
      const { data: dupKeys } = await supabase.rpc('find_existing_duplicate_keys' as never, {
        p_phones: phones, p_domains: domains,
      } as never)
      const keys = (dupKeys ?? []) as { phone_digits: string; domain: string }[]
      dupPhones = new Set(keys.map(k => k.phone_digits).filter(Boolean))
      dupDomains = new Set(keys.map(k => k.domain).filter(Boolean))
    }
    const batchRows = rawBatch.filter(r => {
      const isDup = (dupPhones.has(normalizePhone(r.phone)) && normalizePhone(r.phone) !== '')
        || (dupDomains.has(normalizeDomain(siteOf(r) ?? '')) && normalizeDomain(siteOf(r) ?? '') !== '')
      if (isDup) skipped++
      return !isDup
    })

    const batch = batchRows.map(r => ({
      org_id: orgId,
      name: r.name.trim(),
      email: r.email.trim() || null,
      phone: r.phone.trim() || null,
      category: r.category.trim() || null,
      address: r.address.trim() || null,
      city: r.city.trim() || null,
      state: r.state.trim().toUpperCase().slice(0, 2) || null,
      // Só http(s) chega ao banco (CHECK da migration 633): planilha com `www.loja.com.br` ganha https://; `javascript:`, credenciais
      // embutidas e texto que não parece endereço (`n/a`, `-`, `0`) viram null e o lead entra sem site.
      website: siteOf(r),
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

    if (batch.length === 0) continue // todo o lote era duplicado — nada a upsertar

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
