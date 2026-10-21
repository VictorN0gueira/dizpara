// Fakes compartilhados pelos testes do follow-up por estágio. NÃO é
// deployado -- mesmo contrato de ai-tools-test-fakes.ts (Plano 2).
export interface FakeCalls {
  inserts: Array<{ table: string; row: Record<string, unknown> }>
  updates: Array<{ table: string; values: Record<string, unknown>; match: Record<string, unknown> }>
}

type TableResult = { data: unknown; error: { message: string } | null }

// deno-lint-ignore no-explicit-any
export function makeFakeSupabase(tables: Record<string, TableResult> = {}, rpcs: Record<string, TableResult> = {}): { client: any; calls: FakeCalls } {
  const calls: FakeCalls = { inserts: [], updates: [] }
  const client = {
    // Achado HIGH H3 (auditoria paridade 2026-10-02): processFollowupDue
    // passou a chamar check_subscription_active -- default 'ok' (assinatura
    // ativa) preserva o comportamento dos testes existentes, que não testam
    // esse gate especificamente. Override via segundo parâmetro quando um
    // teste precisar simular org suspensa.
    rpc(name: string, _args?: Record<string, unknown>) {
      return Promise.resolve(rpcs[name] ?? { data: 'ok', error: null })
    },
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
      // Fix 3 (review final whole-branch, Task 16): processFollowupDue passou
      // a encadear `.lte('scheduled_for', ...)` na reivindicação atômica do
      // lease -- mesmo padrão de `.eq`/`.gte`, só acumula o match.
      chain.lte = (col: string, val: unknown) => { chain._match = { ...(chain._match ?? {}), [col]: val }; return chain }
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
        updateChain.lte = (col: string, val: unknown) => { match = { ...match, [col]: val }; return updateChain }
        // Fix 3: processFollowupDue agora encadeia
        // `.update(...).eq(...).eq(...).lte(...).select('*')` pra reivindicar
        // atomicamente o agendamento vencido (lease), em vez do SELECT simples
        // que havia antes -- diferente do `.update(...).eq(...)` "solto" (sem
        // select, suportado por `.then` abaixo), que só precisa de
        // `{error: null}`. Resolve com o MESMO `result` fixo configurado pra
        // tabela, mas em formato de array (o `.select()` real do supabase-js
        // sempre devolve array) -- `data` null/ausente vira `[]` (simula "0
        // linhas reivindicadas", cenário de corrida/já processada por outra
        // invocação, ou agendamento que deixou de ser pending/vencido).
        updateChain.select = (_cols?: string) => {
          calls.updates.push({ table, values, match })
          const rows = result.data == null ? [] : Array.isArray(result.data) ? result.data : [result.data]
          return Promise.resolve({ data: rows, error: result.error })
        }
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
