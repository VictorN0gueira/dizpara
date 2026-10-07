// Redator dos dumps de payload cru dos handlers de coexistência (echo, contatos,
// histórico). Interruptor DESLIGADO = idêntico ao que existe hoje
// (JSON.stringify(...).slice(...)); LIGADO = BSUID e username viram "[redigido]"
// (regra do spec: BSUID/username nunca em log persistente).

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { stringifyForLog } from './log-redact.ts'

function withFlag<T>(on: boolean, fn: () => T): T {
  const prev = Deno.env.get('BSUID_SUPPORT')
  if (on) Deno.env.set('BSUID_SUPPORT', 'on')
  else Deno.env.delete('BSUID_SUPPORT')
  try {
    return fn()
  } finally {
    if (prev === undefined) Deno.env.delete('BSUID_SUPPORT')
    else Deno.env.set('BSUID_SUPPORT', prev)
  }
}

const PAYLOAD = {
  metadata: { phone_number_id: 'PNID-1' },
  contacts: [{ profile: { name: 'Maria', username: 'maria_usuario' }, wa_id: '5581999990001', user_id: 'US.BSUID0000000001', parent_user_id: 'US.ENT.PARENT00000001' }],
  message_echoes: [{ to: '5581999990001', to_user_id: 'US.BSUID0000000001', to_parent_user_id: 'US.ENT.PARENT00000001', id: 'wamid.X' }],
  messages: [{ from_user_id: 'US.BSUID0000000001', from_parent_user_id: 'US.ENT.PARENT00000001' }],
  state_sync: [{ contact: { user_id: 'US.BSUID0000000001', username: 'maria_usuario', phone_number: '5581999990001' } }],
  history: [{ threads: [{ context: { user_id: 'US.BSUID0000000001', parent_user_id: 'US.ENT.PARENT00000001', username: 'maria_usuario' } }] }],
  user_id_update: [{ user_id: { previous: 'US.OLD0000000000001', current: 'US.BSUID0000000001' }, parent_user_id: { previous: 'US.ENT.OLD', current: 'US.ENT.NEW' } }],
}

Deno.test('stringifyForLog - redige SEMPRE, com o interruptor DESLIGADO também (a Meta já manda BSUID/username em todo webhook, então o log persistente já os receberia hoje)', () => {
  const out = withFlag(false, () => stringifyForLog(PAYLOAD, 100_000))
  for (const secret of ['US.BSUID0000000001', 'US.ENT.PARENT00000001', 'maria_usuario', 'US.OLD0000000000001']) {
    assertEquals(out.includes(secret), false, `vazou ${secret}`)
  }
  assertEquals(out.includes('[redigido]'), true)
  assertEquals(withFlag(false, () => stringifyForLog(undefined, 2000)), 'null')
})

Deno.test('stringifyForLog - payload SEM nenhum campo de BSUID sai idêntico ao JSON.stringify(...).slice(...) de hoje (só o texto de log muda, e só onde há dado pessoal)', () => {
  const plain = { metadata: { phone_number_id: 'PNID-1' }, messages: [{ from: '5581999990001', id: 'wamid.X', type: 'text' }] }
  assertEquals(withFlag(false, () => stringifyForLog(plain, 2000)), JSON.stringify(plain).slice(0, 2000))
  assertEquals(withFlag(true, () => stringifyForLog(plain, 2000)), JSON.stringify(plain).slice(0, 2000))
})

Deno.test('stringifyForLog - interruptor LIGADO: BSUID, BSUID pai e username somem em qualquer nível', () => {
  const out = withFlag(true, () => stringifyForLog(PAYLOAD, 100_000))
  for (const secret of ['US.BSUID0000000001', 'US.ENT.PARENT00000001', 'maria_usuario', 'US.OLD0000000000001', 'US.ENT.OLD', 'US.ENT.NEW']) {
    assertEquals(out.includes(secret), false, `vazou ${secret}`)
  }
  assertEquals(out.includes('[redigido]'), true)
})

Deno.test('stringifyForLog - LIGADO preserva o resto do payload (telefone/ids seguem como hoje) e respeita o teto', () => {
  const out = withFlag(true, () => stringifyForLog(PAYLOAD, 100_000))
  assertEquals(out.includes('"phone_number_id":"PNID-1"'), true)
  assertEquals(out.includes('wamid.X'), true)
  assertEquals(withFlag(true, () => stringifyForLog(PAYLOAD, 50)).length, 50)
})

Deno.test('stringifyForLog - LIGADO: valor ausente vira "null" e não lança', () => {
  assertEquals(withFlag(true, () => stringifyForLog(undefined, 100)), 'null')
  assertEquals(withFlag(true, () => stringifyForLog(null, 100)), 'null')
})
