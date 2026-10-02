// Fakes compartilhados pelos testes do follow-up por estágio. NÃO é
// deployado -- mesmo contrato de ai-tools-test-fakes.ts (Plano 2).
export interface FakeCalls {
  inserts: Array<{ table: string; row: Record<string, unknown> }>
  updates: Array<{ table: string; values: Record<string, unknown>; match: Record<string, unknown> }>
}

type TableResult = { data: unknown; error: { message: string } | null }

// deno-lint-ignore no-explicit-any
export function makeFakeSupabase(tables: Record<string, TableResult> = {}): any {
  const calls: FakeCalls = { inserts: [], updates: [] }
  const client = {
    from(table: string) {
      const result = tables[table] ?? { data: null, error: null }
      // deno-lint-ignore no-explicit-any
      const chain: any = {}
      chain.select = () => chain
      chain.eq = (col: string, val: unknown) => { chain._match = { ...(chain._match ?? {}), [col]: val }; return chain }
      chain.is = (col: string, val: unknown) => { chain._match = { ...(chain._match ?? {}), [col]: val }; return chain }
      // Ajuste sobre o brief original (Task 6): processFollowupDue encadeia
      // `.gte('sent_at', ...)` na query de whatsapp_messages, e o chain não
      // tinha esse método -- achado rodando o teste RED/GREEN desta task
      // ("TypeError: ... .gte is not a function"). Mesmo padrão de `.eq`/`.is`:
      // só acumula o match, não filtra de fato (a resolução é sempre pelo
      // `result` fixo da tabela).
      chain.gte = (col: string, val: unknown) => { chain._match = { ...(chain._match ?? {}), [col]: val }; return chain }
      chain.insert = (row: Record<string, unknown>) => { calls.inserts.push({ table, row }); return Promise.resolve({ error: null }) }
      chain.update = (values: Record<string, unknown>) => {
        // Ajuste sobre o brief original: o `.eq` de 1 chamada só devolvia uma
        // Promise, o que quebrava `.update(...).eq('lead_id', x).eq('status', y)`
        // (2 `.eq` encadeados, como `onLeadStatusChanged` usa de verdade) com
        // "TypeError: ... .eq is not a function" -- achado rodando o teste RED/GREEN
        // desta task. Agora acumula o match em qualquer número de `.eq` encadeados
        // e só registra a chamada quando o resultado é de fato `await`-ado.
        let match: Record<string, unknown> = { ...(chain._match ?? {}) }
        // deno-lint-ignore no-explicit-any
        const updateChain: any = {}
        updateChain.eq = (col: string, val: unknown) => { match = { ...match, [col]: val }; return updateChain }
        updateChain.then = (resolve: (r: { error: null }) => void) => {
          calls.updates.push({ table, values, match })
          resolve({ error: null })
        }
        return updateChain
      }
      chain.maybeSingle = () => Promise.resolve(result)
      chain.then = (resolve: (r: TableResult) => void) => resolve(result) // suporta "await supabase.from(x).select(...)" sem maybeSingle
      return chain
    },
  }
  return { client, calls }
}

export function makeRule(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'rule-1',
    org_id: 'org-1',
    status: 'em_contato',
    trigger_type: 'immediate',
    delay_hours: null,
    repeat_interval_hours: null,
    max_attempts: 1,
    channel_type: 'email',
    email_config_id: 'cfg-1',
    instance_id: null,
    message_body: 'Olá {nome}',
    whatsapp_template_id: null,
    is_active: true,
    ...overrides,
  }
}

export function makeSchedule(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'sched-1', org_id: 'org-1', lead_id: 'lead-1', rule_id: 'rule-1',
    scheduled_for: new Date(Date.now() - 1000).toISOString(),
    attempts_sent: 0, status: 'pending', last_sent_at: null,
    ...overrides,
  }
}

export function makeLead(overrides: Partial<Record<string, unknown>> = {}) {
  return { id: 'lead-1', org_id: 'org-1', status: 'em_contato', ...overrides }
}
