// Teste do guard anti-ban compartilhado (whatsapp-send-guard.ts) — nunca
// tinha teste apesar da convenção forte de *.test.ts ao lado da implementação
// neste diretório. Achado na revisão de segurança da Task 6 (Fase 2, camada
// de provedor e envio da API oficial do WhatsApp): o bypass total pra
// provider='meta_official' (linha "if (instance.provider === 'meta_official')
// return { blocked: false }") nunca tinha sido exercitado por teste — só
// leitura de código.
//
// Bloco E (Task 6): o bypass total virou 3 caminhos -- os 3 primeiros testes
// abaixo substituem o antigo teste único "bypass total, sem chamar nenhuma
// RPC" (dividido conforme o plano do Bloco E):
// 1) quality_rating='RED' bloqueia, sem chamar RPC nem consultar elegibilidade
//    (supabase.from também lança, provando que checkOfficialWhatsAppEligibility
//    nem chega a ser invocada quando RED já decide sozinho).
// 2) elegibilidade negativa (kill-switch OU plano) bloqueia quando
//    quality_rating não é RED.
// 3) caminho feliz (não-RED + elegível) segue liberado SEM chamar nenhuma RPC
//    de aquecimento -- mesma garantia de performance/custo do teste original.
// 4) provider 'evolution' / undefined / null NÃO ativam o bypass — caem no
//    fluxo normal, que de fato chama get_instance_health/get_instance_sent_today.
//
// Cuidado de não-flakiness: isMadrugadaFloorActive() (importado de warmup.ts)
// usa Date.now() real e não é injetável — sem cuidado, o teste 4 seria flaky
// entre 00h-06h BRT (o guard bloquearia no piso de madrugada ANTES de chegar
// nas RPCs, e rpcCalled ficaria false por um motivo não relacionado ao
// bypass que este teste realmente verifica). Por isso o teste 4 congela
// Date.now() num horário fixo de BRT diurno (meio-dia) enquanto roda —
// isMadrugadaFloorActive() calcula a hora BRT a partir de Date.now(), então
// isso é suficiente sem precisar de nenhuma lib externa de fake timers.
// getWarmupState() usa `new Date()` (não Date.now()) como default do
// parâmetro `now`, então não é afetado por esse patch — connected_at é
// setado para "agora" de verdade, o que sempre dá dia 1 de aquecimento,
// não importa quando o teste rode.
//
// Fase 2, Bloco 3 (Task 2): o bypass de meta_official ganhou um teto de
// volume real (getTierDailyCap) -- o teste 3 (caminho feliz) precisou ser
// ajustado pra usar messaging_limit_tier: 'TIER_UNLIMITED' (único caso em
// que a garantia "zero RPC" continua válida) e ganhou 4 testes novos: teto
// de TIER_50 atingido/não atingido, o padrão TIER_250 pra tier null, e a
// confirmação (via contador de chamadas, não só resultado final) de que
// TIER_UNLIMITED nunca chama get_instance_sent_today.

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

// Fake supabase compartilhado pelos 3 testes de meta_official abaixo — cobre
// tanto o `.rpc(...)` (aquecimento, deve permanecer nunca chamado pra este
// provider) quanto o `.from('organizations')...maybeSingle()` que
// checkOfficialWhatsAppEligibility usa por baixo dos panos.
function fakeSupabaseMetaOfficial(
  org: { plan: string; official_whatsapp_blocked: boolean } | null,
  opts: { rpcThrows?: boolean; fromThrows?: boolean } = {},
  // deno-lint-ignore no-explicit-any
): any {
  const rpcThrows = opts.rpcThrows ?? true
  const fromThrows = opts.fromThrows ?? false
  return {
    rpc: (fn: string) => {
      if (rpcThrows) throw new Error(`RPC "${fn}" não deveria ser chamada pro provider meta_official`)
      return Promise.resolve({ data: null })
    },
    from: (table: string) => {
      if (fromThrows) throw new Error(`organizations não deveria ser consultada neste caminho (tabela: ${table})`)
      if (table !== 'organizations') throw new Error(`tabela inesperada: ${table}`)
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () => Promise.resolve({ data: org, error: null }),
          }),
        }),
      }
    },
  }
}

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + quality_rating RED: bloqueia sem checar elegibilidade nem RPC',
  async () => {
    // RED decide sozinho -- nem checkOfficialWhatsAppEligibility (from) nem
    // nenhuma RPC de aquecimento devem ser chamadas.
    const supabase = fakeSupabaseMetaOfficial(null, { fromThrows: true })

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: 'RED' }),
      'org-1',
    )

    assertEquals(result.blocked, true)
    assertEquals(result.reason, 'qualidade RED na Meta (API oficial) -- envio bloqueado preventivamente')
    // Achado real (2026-09-30, silent-failure-hunter): trigger-processor e
    // flow-processor só tratavam `reason` (string livre, só pra log) --
    // nenhum dos dois notificava o cliente. `code` é o contrato estável que
    // notify-org-send-blocked.ts usa pra decidir SE/COMO notificar, sem
    // depender de parsear texto em português.
    assertEquals(result.code, 'quality_red')
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + kill-switch administrativo ativo: bloqueia',
  async () => {
    const supabase = fakeSupabaseMetaOfficial({ plan: 'business', official_whatsapp_blocked: true })

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: null }),
      'org-1',
    )

    assertEquals(result.blocked, true)
    assertEquals(result.reason, 'canal oficial do WhatsApp bloqueado administrativamente (kill-switch)')
    assertEquals(result.code, 'org_blocked')
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + plano sem direito ao canal oficial: bloqueia',
  async () => {
    const supabase = fakeSupabaseMetaOfficial({ plan: 'basico', official_whatsapp_blocked: false })

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: null }),
      'org-1',
    )

    assertEquals(result.blocked, true)
    assertEquals(result.reason, 'plano atual não inclui o canal oficial do WhatsApp (Meta)')
    assertEquals(result.code, 'plan_ineligible')
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official: caminho feliz (não-RED + elegível + tier ilimitado) libera sem chamar RPC nenhuma',
  async () => {
    // Mesma garantia do teste original que este substitui: o caminho feliz do
    // meta_official não paga o custo de get_instance_health (aquecimento nunca
    // se aplica a este provider). Desde a Fase 2/Bloco 3, um tier FINITO
    // (inclusive o padrão TIER_250 quando messaging_limit_tier é null/undefined)
    // passou a chamar get_instance_sent_today de propósito -- ver os testes de
    // teto de tier abaixo. Este teste específico usa TIER_UNLIMITED
    // (tierCap=Infinity) para preservar a garantia de "zero RPC" no caso em
    // que ela ainda é válida.
    const supabase = fakeSupabaseMetaOfficial({ plan: 'pro', official_whatsapp_blocked: false })

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_UNLIMITED' }),
      'org-1',
    )

    assertEquals(result, { blocked: false })
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + messaging_limit_tier TIER_50: teto atingido bloqueia',
  async () => {
    const supabase = fakeSupabaseMetaOfficial({ plan: 'pro', official_whatsapp_blocked: false })
    // Sobrescreve o rpc genérico do helper (que por padrão lança pra QUALQUER
    // chamada) pra devolver sentToday >= teto do TIER_50 (50) neste cenário
    // específico.
    supabase.rpc = (fn: string) => {
      if (fn !== 'get_instance_sent_today') throw new Error(`RPC inesperada neste teste: ${fn}`)
      return Promise.resolve({ data: 50 })
    }

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_50' }),
      'org-1',
    )

    assertEquals(result.blocked, true)
    assertEquals(result.reason, 'teto diário do tier da Meta atingido (50/50)')
    assertEquals(result.code, 'tier_daily_cap')
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + messaging_limit_tier TIER_50: abaixo do teto libera',
  async () => {
    const supabase = fakeSupabaseMetaOfficial({ plan: 'pro', official_whatsapp_blocked: false })
    supabase.rpc = (fn: string) => {
      if (fn !== 'get_instance_sent_today') throw new Error(`RPC inesperada neste teste: ${fn}`)
      return Promise.resolve({ data: 10 })
    }

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_50' }),
      'org-1',
    )

    assertEquals(result, { blocked: false })
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + messaging_limit_tier null: usa o padrão TIER_250 (250 bloqueia, 249 libera)',
  async () => {
    const supabaseAtCap = fakeSupabaseMetaOfficial({ plan: 'pro', official_whatsapp_blocked: false })
    supabaseAtCap.rpc = (fn: string) => {
      if (fn !== 'get_instance_sent_today') throw new Error(`RPC inesperada neste teste: ${fn}`)
      return Promise.resolve({ data: 250 })
    }
    const blockedResult = await checkWhatsAppSendGuard(
      supabaseAtCap,
      baseInstance({ provider: 'meta_official', quality_rating: 'GREEN', messaging_limit_tier: null }),
      'org-1',
    )
    assertEquals(blockedResult.blocked, true)
    assertEquals(blockedResult.reason, 'teto diário do tier da Meta atingido (250/250)')

    const supabaseBelowCap = fakeSupabaseMetaOfficial({ plan: 'pro', official_whatsapp_blocked: false })
    supabaseBelowCap.rpc = (fn: string) => {
      if (fn !== 'get_instance_sent_today') throw new Error(`RPC inesperada neste teste: ${fn}`)
      return Promise.resolve({ data: 249 })
    }
    const releasedResult = await checkWhatsAppSendGuard(
      supabaseBelowCap,
      baseInstance({ provider: 'meta_official', quality_rating: 'GREEN', messaging_limit_tier: null }),
      'org-1',
    )
    assertEquals(releasedResult, { blocked: false })
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider meta_official + messaging_limit_tier TIER_UNLIMITED: nunca chama get_instance_sent_today',
  async () => {
    // Diferente dos testes acima: aqui o teto é Infinity (Number.isFinite ===
    // false), então o código nem deveria entrar no bloco que monta a chamada
    // de get_instance_sent_today -- verificado por contador de chamadas, não
    // só pelo resultado final (`blocked: false` sozinho não provaria isso,
    // já que um sentToday baixo também resultaria em `blocked: false`).
    let sentTodayCallCount = 0
    // deno-lint-ignore no-explicit-any
    const supabase: any = {
      rpc: (fn: string) => {
        if (fn === 'get_instance_sent_today') sentTodayCallCount++
        return Promise.resolve({ data: null })
      },
      from: (table: string) => {
        if (table !== 'organizations') throw new Error(`tabela inesperada: ${table}`)
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { plan: 'pro', official_whatsapp_blocked: false }, error: null }),
            }),
          }),
        }
      },
    }

    const result = await checkWhatsAppSendGuard(
      supabase,
      baseInstance({ provider: 'meta_official', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_UNLIMITED' }),
      'org-1',
    )

    assertEquals(sentTodayCallCount, 0)
    assertEquals(result, { blocked: false })
  },
)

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

Deno.test(
  'checkWhatsAppSendGuard — get_instance_health/get_instance_sent_today retornando error: loga explicitamente em vez de falhar em silêncio (achado silent-failure-hunter, 2026-09-30)',
  async () => {
    // Antes desta correção, as 3 chamadas de RPC deste arquivo destructuravam
    // só `{ data }` -- um `error` da RPC (rede, permissão revogada, função
    // renomeada) ficava 100% silencioso, caindo no fallback (sentToday=0,
    // health=null) sem nenhum rastro. Este teste trava esse contrato: o
    // comportamento de fail-open continua (sem bloquear por falha nossa),
    // mas agora passa por console.error.
    const originalDateNow = Date.now
    Date.now = () => NOON_BRT_AS_UTC_MS
    const originalConsoleError = console.error
    const loggedMessages: string[] = []
    console.error = (...args: unknown[]) => {
      loggedMessages.push(args.map((a) => String(a)).join(' '))
    }

    try {
      // deno-lint-ignore no-explicit-any
      const supabase: any = {
        rpc: (fn: string) => {
          if (fn === 'get_instance_health') {
            return Promise.resolve({ data: null, error: { message: 'erro simulado de get_instance_health' } })
          }
          if (fn === 'get_instance_sent_today') {
            return Promise.resolve({ data: null, error: { message: 'erro simulado de get_instance_sent_today' } })
          }
          throw new Error(`RPC inesperada neste teste: ${fn}`)
        },
      }

      const result = await checkWhatsAppSendGuard(
        supabase,
        baseInstance({
          connected_at: new Date().toISOString(),
          risk_profile: 'equilibrado',
          provider: 'evolution',
        }),
        'org-1',
      )

      // Fail-open preservado: nenhum bloqueio novo introduzido por uma falha
      // nossa de RPC -- só a diagnosticabilidade mudou.
      assertEquals(result, { blocked: false })

      const joined = loggedMessages.join('\n')
      assertEquals(joined.includes('get_instance_health'), true, 'deveria logar a falha de get_instance_health')
      assertEquals(joined.includes('erro simulado de get_instance_health'), true)
      assertEquals(
        joined.includes('get_instance_sent_today'),
        true,
        'deveria logar a falha de get_instance_sent_today',
      )
      assertEquals(joined.includes('erro simulado de get_instance_sent_today'), true)
    } finally {
      Date.now = originalDateNow
      console.error = originalConsoleError
    }
  },
)

// Dois testes novos (2026-09-30, mesmo achado silent-failure-hunter acima):
// confirmam que os 2 motivos de bloqueio exclusivos do provider 'evolution'
// também ganharam `code` -- mas um código DIFERENTE dos 4 do meta_official,
// de propósito: notify-org-send-blocked.ts só aceita os 4 códigos
// acionáveis por tipo (SendBlockedNotifiableCode), então 'madrugada_floor'/
// 'warmup_daily_cap' nunca batem nesse union e o caller (trigger-processor/
// flow-processor) nunca tenta notificar por eles -- são travas ROTINEIRAS
// (toda noite / todo dia ao bater o volume normal), não falhas reais.
const MIDNIGHT_BRT_AS_UTC_MS = new Date('2026-01-15T05:00:00.000Z').getTime() // 02h BRT

Deno.test(
  'checkWhatsAppSendGuard — provider evolution + piso de madrugada ativo: bloqueia com code=madrugada_floor',
  async () => {
    const originalDateNow = Date.now
    Date.now = () => MIDNIGHT_BRT_AS_UTC_MS
    try {
      // deno-lint-ignore no-explicit-any
      const supabase: any = {
        rpc: () => {
          throw new Error('nenhuma RPC deveria ser chamada -- piso de madrugada decide antes')
        },
      }

      const result = await checkWhatsAppSendGuard(
        supabase,
        baseInstance({ connected_at: new Date().toISOString(), risk_profile: 'equilibrado', provider: 'evolution' }),
        'org-1',
      )

      assertEquals(result.blocked, true)
      assertEquals(result.code, 'madrugada_floor')
    } finally {
      Date.now = originalDateNow
    }
  },
)

Deno.test(
  'checkWhatsAppSendGuard — provider evolution + teto diário de aquecimento/saúde atingido: bloqueia com code=warmup_daily_cap',
  async () => {
    const originalDateNow = Date.now
    Date.now = () => NOON_BRT_AS_UTC_MS
    try {
      // deno-lint-ignore no-explicit-any
      const supabase: any = {
        rpc: (fn: string) => {
          if (fn === 'get_instance_health') {
            return Promise.resolve({
              data: { score: 100, reply_rate_pct: 50, days_since_last_send: 0, active_days_7d: 7 },
            })
          }
          if (fn === 'get_instance_sent_today') {
            // Bem acima de qualquer teto de aquecimento plausível pra
            // garantir estouro independente do dia de aquecimento calculado.
            return Promise.resolve({ data: 999999 })
          }
          return Promise.resolve({ data: null })
        },
      }

      const result = await checkWhatsAppSendGuard(
        supabase,
        baseInstance({ connected_at: new Date().toISOString(), risk_profile: 'equilibrado', provider: 'evolution' }),
        'org-1',
      )

      assertEquals(result.blocked, true)
      assertEquals(result.code, 'warmup_daily_cap')
    } finally {
      Date.now = originalDateNow
    }
  },
)
