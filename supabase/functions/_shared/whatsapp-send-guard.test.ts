// Teste do guard anti-ban compartilhado (whatsapp-send-guard.ts) — nunca
// tinha teste apesar da convenção forte de *.test.ts ao lado da implementação
// neste diretório. Achado na revisão de segurança da Task 6 (Fase 2, camada
// de provedor e envio da API oficial do WhatsApp): o bypass total pra
// provider='meta_official' (linha "if (instance.provider === 'meta_official')
// return { blocked: false }") nunca tinha sido exercitado por teste — só
// leitura de código.
//
// Cobre:
// 1) bypass 'meta_official' retorna cedo SEM chamar nenhuma RPC (prova via
//    mock de supabase.rpc que lança se for chamado).
// 2) provider 'evolution' / undefined / null NÃO ativam o bypass — caem no
//    fluxo normal, que de fato chama get_instance_health/get_instance_sent_today.
//
// Cuidado de não-flakiness: isMadrugadaFloorActive() (importado de warmup.ts)
// usa Date.now() real e não é injetável — sem cuidado, o teste 2 seria flaky
// entre 00h-06h BRT (o guard bloquearia no piso de madrugada ANTES de chegar
// nas RPCs, e rpcCalled ficaria false por um motivo não relacionado ao
// bypass que este teste realmente verifica). Por isso o teste 2 congela
// Date.now() num horário fixo de BRT diurno (meio-dia) enquanto roda —
// isMadrugadaFloorActive() calcula a hora BRT a partir de Date.now(), então
// isso é suficiente sem precisar de nenhuma lib externa de fake timers.
// getWarmupState() usa `new Date()` (não Date.now()) como default do
// parâmetro `now`, então não é afetado por esse patch — connected_at é
// setado para "agora" de verdade, o que sempre dá dia 1 de aquecimento,
// não importa quando o teste rode.

import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { checkWhatsAppSendGuard, type WhatsAppGuardInstance } from './whatsapp-send-guard.ts'

// Meio-dia BRT (UTC-3) fixo, bem longe da janela 00h-06h BRT do piso de
// madrugada — usado só pra congelar Date.now() durante o teste 2.
const NOON_BRT_AS_UTC_MS = new Date('2026-01-15T15:00:00.000Z').getTime()

function baseInstance(overrides: Partial<WhatsAppGuardInstance>): WhatsAppGuardInstance {
  return {
    id: 'instance-1',
    connected_at: null,
    risk_profile: null,
    ...overrides,
  }
}

Deno.test('checkWhatsAppSendGuard — provider meta_official: bypass total, sem chamar nenhuma RPC', async () => {
  const supabase = {
    rpc: (fn: string) => {
      throw new Error(`RPC "${fn}" não deveria ser chamada pro bypass meta_official`)
    },
  }

  const result = await checkWhatsAppSendGuard(
    // deno-lint-ignore no-explicit-any
    supabase as any,
    baseInstance({ provider: 'meta_official' }),
    'org-1',
  )

  assertEquals(result, { blocked: false })
})

Deno.test(
  'checkWhatsAppSendGuard — provider evolution/undefined/null NÃO ativam o bypass (fluxo normal chama as RPCs)',
  async () => {
    const originalDateNow = Date.now
    Date.now = () => NOON_BRT_AS_UTC_MS

    try {
      const providers: Array<string | null | undefined> = ['evolution', undefined, null]

      for (const provider of providers) {
        let rpcCalled = false

        const supabase = {
          rpc: (fn: string) => {
            rpcCalled = true
            if (fn === 'get_instance_health') {
              return Promise.resolve({
                data: { score: 100, reply_rate_pct: 50, days_since_last_send: 0, active_days_7d: 7 },
              })
            }
            if (fn === 'get_instance_sent_today') {
              return Promise.resolve({ data: 0 })
            }
            return Promise.resolve({ data: null })
          },
        }

        const result = await checkWhatsAppSendGuard(
          // deno-lint-ignore no-explicit-any
          supabase as any,
          baseInstance({
            connected_at: new Date().toISOString(),
            risk_profile: 'equilibrado',
            provider,
          }),
          'org-1',
        )

        assertEquals(
          rpcCalled,
          true,
          `provider=${provider} deveria ter caído no fluxo normal (chamando RPC), não no bypass meta_official`,
        )
        // Saudável (score 100, sem envios hoje) — não deveria bloquear.
        assertEquals(result, { blocked: false })
      }
    } finally {
      Date.now = originalDateNow
    }
  },
)
