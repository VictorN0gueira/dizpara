// Supabase FALSO dos testes de identidade BSUID (lead_whatsapp_identities, leads,
// whatsapp_webhook_dedup). Não é um teste (nome sem ".test"): compartilhado por
// lead-identity.test.ts e meta-whatsapp-webhook/handle-system-message.test.ts.
// Só implementa o que o código sob teste usa: select(...).eq/is/order/limit/maybeSingle,
// insert(row) com UNIQUE por tabela e update(patch).eq/is encadeável.

// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>

export interface Call { table: string; op: 'select' | 'insert' | 'update'; filters: Array<[string, string, unknown]>; payload?: unknown }

export interface FakeOpts {
  /** "tabela.op" -> erro devolvido (a mensagem leva o BSUID de propósito, como o PostgREST real faria). */
  errors?: Record<string, { code: string; message: string }>
  /** "tabela.op" que nunca resolvem (para provar o timeout). */
  hang?: string[]
}

// UNIQUE por tabela (a violação devolve 23505 como o PostgREST real).
const UNIQUE_KEYS: Record<string, string[]> = {
  lead_whatsapp_identities: ['org_id', 'bsuid'],
  whatsapp_webhook_dedup: ['org_id', 'external_id'],
}

export function makeFake(tables: Record<string, Row[]>, opts: FakeOpts = {}) {
  const calls: Call[] = []
  const matches = (row: Row, filters: Call['filters']) =>
    filters.every(([kind, col, val]) => {
      if (kind === 'eq') return row[col] === val
      if (kind === 'in') return (val as unknown[]).includes(row[col])
      return row[col] == null // 'is' null
    })

  const client = {
    from(table: string) {
      const rows = (tables[table] ??= [])
      return {
        select(_cols: string) {
          const call: Call = { table, op: 'select', filters: [] }
          calls.push(call)
          // deno-lint-ignore no-explicit-any
          const chain: any = {
            eq: (col: string, val: unknown) => { call.filters.push(['eq', col, val]); return chain },
            is: (col: string, val: unknown) => { call.filters.push(['is', col, val]); return chain },
            in: (col: string, vals: unknown[]) => { call.filters.push(['in', col, vals]); return chain },
            order: () => chain,
            limit: () => chain,
            // Leitura em LISTA (sem maybeSingle): thenable, como o supabase-js real.
            // deno-lint-ignore no-explicit-any
            then: (resolve: (v: any) => unknown, reject?: (e: unknown) => unknown) => {
              const key = `${table}.select`
              const result = opts.errors?.[key]
                ? { data: null, error: opts.errors[key] }
                : { data: rows.filter(r => matches(r, call.filters)), error: null }
              return Promise.resolve(result).then(resolve, reject)
            },
            maybeSingle: () => {
              const key = `${table}.select`
              if (opts.hang?.includes(key)) return new Promise(() => {})
              if (opts.errors?.[key]) return Promise.resolve({ data: null, error: opts.errors[key] })
              return Promise.resolve({ data: rows.find(r => matches(r, call.filters)) ?? null, error: null })
            },
          }
          return chain
        },
        insert(row: Row) {
          calls.push({ table, op: 'insert', filters: [], payload: row })
          const key = `${table}.insert`
          if (opts.errors?.[key]) return Promise.resolve({ error: opts.errors[key] })
          const uniqueKey = UNIQUE_KEYS[table]
          if (uniqueKey && rows.some(r => uniqueKey.every(col => r[col] === row[col]))) {
            return Promise.resolve({ error: { code: '23505', message: `duplicate key (${uniqueKey.join(', ')})=(${uniqueKey.map(c => row[c]).join(', ')})` } })
          }
          rows.push({ ...row })
          return Promise.resolve({ error: null })
        },
        update(patch: Row) {
          const call: Call = { table, op: 'update', filters: [], payload: patch }
          calls.push(call)
          // Encadeável (`.eq().eq().is()`) e "thenable": o filtro é aplicado quando o await resolve,
          // como no PostgREST real.
          // deno-lint-ignore no-explicit-any
          const chain: any = {
            eq: (col: string, val: unknown) => { call.filters.push(['eq', col, val]); return chain },
            is: (col: string, val: unknown) => { call.filters.push(['is', col, val]); return chain },
            // deno-lint-ignore no-explicit-any
            then: (resolve: (v: any) => unknown, reject?: (e: unknown) => unknown) => {
              const key = `${table}.update`
              if (opts.errors?.[key]) return Promise.resolve({ error: opts.errors[key] }).then(resolve, reject)
              rows.filter(r => matches(r, call.filters)).forEach(r => Object.assign(r, patch))
              return Promise.resolve({ error: null }).then(resolve, reject)
            },
          }
          return chain
        },
      }
    },
  }
  return { client, calls, tables }
}
