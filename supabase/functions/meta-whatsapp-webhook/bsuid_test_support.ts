// Utilitários compartilhados pelos testes BSUID do webhook da Meta
// (golden_bsuid_path.test.ts e golden_bsuid_coexistence.test.ts). Não é um
// teste: só valores sintéticos e helpers sobre o harness de golden_harness.ts.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { runWebhook, type RecordedCall, type Scenario } from './golden_harness.ts'

export const BSUID = 'US.13491208655302741918'
export const PARENT_BSUID = 'US.ENT.11815799212886844830'
export const USERNAME = 'usernamegolden'
export const WAMID = 'wamid.golden.in1'
export const SECRETS = [BSUID, PARENT_BSUID, USERNAME, WAMID]

export const IDENTITIES = '/rest/v1/lead_whatsapp_identities'
export const MESSAGES = '/rest/v1/whatsapp_messages'

/** Liga/desliga os interruptores só durante o teste e restaura o ambiente. */
export async function withFlags<T>(flags: { support?: 'on' | 'off'; statuses?: 'on' | 'off' }, fn: () => Promise<T>): Promise<T> {
  const previous = {
    support: Deno.env.get('BSUID_SUPPORT'),
    statuses: Deno.env.get('BSUID_CAPTURE_STATUSES'),
  }
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) Deno.env.delete(name)
    else Deno.env.set(name, value)
  }
  apply('BSUID_SUPPORT', flags.support)
  apply('BSUID_CAPTURE_STATUSES', flags.statuses)
  try {
    return await fn()
  } finally {
    apply('BSUID_SUPPORT', previous.support)
    apply('BSUID_CAPTURE_STATUSES', previous.statuses)
  }
}

/** Roda o webhook capturando console.warn/error/log (para provar que não vaza PII). */
export async function runCapturingLogs(payload: unknown, scenario: Scenario) {
  const logs: string[] = []
  const original = { warn: console.warn, error: console.error, log: console.log }
  const sink = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  console.warn = sink
  console.error = sink
  console.log = sink
  try {
    const result = await runWebhook(payload, scenario)
    return { ...result, logs }
  } finally {
    console.warn = original.warn
    console.error = original.error
    console.log = original.log
  }
}

export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

/** Remove da sequência exatamente as adições previstas do BSUID (para comparar com o golden de telefone). */
export function withoutBsuidAdditions(calls: RecordedCall[]): RecordedCall[] {
  return calls
    .filter(c => !c.target.startsWith(IDENTITIES))
    .map(c => {
      if (c.method === 'POST' && c.target.startsWith(MESSAGES) && c.body && typeof c.body === 'object') {
        const { contact_bsuid: _bsuid, contact_parent_bsuid: _parent, ...rest } = c.body as Record<string, unknown>
        return { ...c, body: rest }
      }
      return c
    })
}

export function find(calls: RecordedCall[], method: string, prefix: string): RecordedCall | undefined {
  return calls.find(c => c.method === method && c.target.startsWith(prefix))
}

export function noSecretIn(logs: string[]): void {
  const joined = logs.join(String.fromCharCode(10))
  for (const secret of SECRETS) assertEquals(joined.includes(secret), false, `o log não pode conter "${secret}"`)
}

export function bsuidTest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name: `bsuid: ${name}`, sanitizeOps: false, sanitizeResources: false, fn })
}
