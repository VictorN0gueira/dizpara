import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { bsuidCaptureStatusesEnabled, bsuidSupportEnabled } from './bsuid-flags.ts'

// Cada teste isola as duas variáveis e restaura o valor original no fim.
function withEnv(values: { support?: string; capture?: string }, fn: () => void): void {
  const prevSupport = Deno.env.get('BSUID_SUPPORT')
  const prevCapture = Deno.env.get('BSUID_CAPTURE_STATUSES')
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) Deno.env.delete(name)
    else Deno.env.set(name, value)
  }
  try {
    apply('BSUID_SUPPORT', values.support)
    apply('BSUID_CAPTURE_STATUSES', values.capture)
    fn()
  } finally {
    apply('BSUID_SUPPORT', prevSupport)
    apply('BSUID_CAPTURE_STATUSES', prevCapture)
  }
}

Deno.test('interruptores - variáveis ausentes: tudo desligado (padrão de produção)', () => {
  withEnv({}, () => {
    assertEquals(bsuidSupportEnabled(), false)
    assertEquals(bsuidCaptureStatusesEnabled(), false)
  })
})

Deno.test('interruptores - só o valor exato "on" liga; qualquer outro é desligado', () => {
  for (const value of ['', 'off', 'ON', 'On', 'true', '1', 'yes', ' on', 'on ']) {
    withEnv({ support: value, capture: value }, () => {
      assertEquals(bsuidSupportEnabled(), false, `BSUID_SUPPORT="${value}" não pode ligar`)
      assertEquals(bsuidCaptureStatusesEnabled(), false, `BSUID_CAPTURE_STATUSES="${value}" não pode ligar`)
    })
  }
})

Deno.test('interruptores - BSUID_SUPPORT=on liga o suporte, mas a captura por status continua desligada', () => {
  withEnv({ support: 'on' }, () => {
    assertEquals(bsuidSupportEnabled(), true)
    assertEquals(bsuidCaptureStatusesEnabled(), false)
  })
})

Deno.test('interruptores - captura por status exige os DOIS ligados', () => {
  withEnv({ support: 'on', capture: 'on' }, () => {
    assertEquals(bsuidSupportEnabled(), true)
    assertEquals(bsuidCaptureStatusesEnabled(), true)
  })
})

Deno.test('interruptores - BSUID_CAPTURE_STATUSES sozinho NÃO liga nada (BSUID_SUPPORT desligado desliga tudo)', () => {
  withEnv({ capture: 'on' }, () => {
    assertEquals(bsuidSupportEnabled(), false)
    assertEquals(bsuidCaptureStatusesEnabled(), false)
  })
  withEnv({ support: 'off', capture: 'on' }, () => {
    assertEquals(bsuidCaptureStatusesEnabled(), false)
  })
})
