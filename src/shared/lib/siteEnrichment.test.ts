import { describe, expect, it } from 'vitest'
import {
  SITE_ENRICH_MAX_PER_REQUEST,
  chunkLeadIds,
  describeEnrichmentCompletion,
  describeSiteEnrichResult,
  mergeSiteEnrichResults,
  parseSiteEnrichResult,
  parseSiteEnrichStatus,
  safeSocialHref,
  siteEnrichErrorFromRpc,
  siteEnrichResultLabel,
  type SiteEnrichRequestResult,
} from './siteEnrichment'

// Enriquecimento pelo site (migration 607): o que a tela diz depois de pedir, os links que ela renderiza e como os lotes se somam.
// O servidor é quem decide elegibilidade e cota; aqui só se prova que o texto mostrado bate com o que o servidor respondeu.

const ok = (enqueued: number, extra: Partial<Extract<SiteEnrichRequestResult, { ok: true }>> = {}): SiteEnrichRequestResult => ({ ok: true, enqueued, ...extra })
const err = (error: string, extra: { max?: number } = {}): SiteEnrichRequestResult => ({ ok: false, error, ...extra })

describe('describeSiteEnrichResult', () => {
  it('todos os pedidos entraram: sucesso, sem falar de leads de fora', () => {
    const out = describeSiteEnrichResult(ok(3), 3)
    expect(out.kind).toBe('success')
    expect(out.message).toContain('3 leads')
    expect(out.message).not.toMatch(/ficaram de fora/i)
  })

  it('um lead só usa o singular', () => {
    expect(describeSiteEnrichResult(ok(1), 1).message).toContain('1 lead ')
  })

  it('entraram menos que o pedido: sucesso e avisa que o resto não era elegível', () => {
    const out = describeSiteEnrichResult(ok(2), 5)
    expect(out.kind).toBe('success')
    expect(out.message).toContain('2 de 5')
    expect(out.message).toMatch(/ficaram de fora/i)
  })

  it('cota do mês esgotada: informa com os números e não promete nada', () => {
    const out = describeSiteEnrichResult(ok(0, { quota_exhausted: true, quota_limit: 900, quota_used: 900 }), 4)
    expect(out.kind).toBe('info')
    expect(out.message).toContain('900')
    expect(out.message).toMatch(/próximo mês|mês que vem/i)
  })

  it('nenhum elegível: explica os motivos possíveis', () => {
    const out = describeSiteEnrichResult(ok(0), 2)
    expect(out.kind).toBe('info')
    expect(out.message).toMatch(/sem site/i)
    expect(out.message).toMatch(/24 h/)
  })

  it('erros do servidor viram texto em português, sem expor o código técnico', () => {
    const cases: Array<[string, RegExp]> = [
      ['not_enabled', /ainda não está liberado/i],
      ['forbidden', /permissão/i],
      ['rate_limited', /aguarde/i],
      ['payment_required', /assinatura/i],
      ['not_authenticated', /entrar|sessão|login/i],
    ]
    for (const [code, pattern] of cases) {
      const out = describeSiteEnrichResult(err(code), 1)
      expect(out.kind).toBe('error')
      expect(out.message).toMatch(pattern)
      expect(out.message).not.toContain(code)
    }
  })

  it('lote grande demais cita o máximo vindo do servidor (e cai no padrão sem ele)', () => {
    expect(describeSiteEnrichResult(err('batch_too_large', { max: 200 }), 300).message).toContain('200')
    expect(describeSiteEnrichResult(err('batch_too_large'), 300).message).toContain(String(SITE_ENRICH_MAX_PER_REQUEST))
  })

  it('erro depois de alguns lotes: diz quantos já tinham entrado na fila', () => {
    const out = describeSiteEnrichResult({ ok: false, error: 'rate_limited', enqueued_before: 200 }, 450)
    expect(out.kind).toBe('error')
    expect(out.message).toMatch(/aguarde/i)
    expect(out.message).toContain('200 leads já entraram na fila')
    expect(describeSiteEnrichResult({ ok: false, error: 'rate_limited', enqueued_before: 1 }, 450).message).toContain('1 lead já entrou na fila')
  })

  it('erro desconhecido: mensagem genérica', () => {
    const out = describeSiteEnrichResult(err('algo_novo'), 1)
    expect(out.kind).toBe('error')
    expect(out.message).toMatch(/não foi possível/i)
    expect(out.message).not.toContain('algo_novo')
  })
})

describe('mergeSiteEnrichResults', () => {
  it('soma o que entrou nos lotes e guarda a cota mais recente', () => {
    const merged = mergeSiteEnrichResults([ok(200, { quota_used: 200, quota_limit: 900 }), ok(50, { quota_used: 250, quota_limit: 900 })])
    expect(merged).toEqual({ ok: true, enqueued: 250, quota_exhausted: false, quota_limit: 900, quota_used: 250 })
  })

  it('cota esgotada em qualquer lote marca o total como esgotado', () => {
    const merged = mergeSiteEnrichResults([ok(10), ok(0, { quota_exhausted: true, quota_limit: 30, quota_used: 30 })])
    expect(merged.ok && merged.quota_exhausted).toBe(true)
    expect(merged.ok && merged.enqueued).toBe(10)
  })

  it('o primeiro erro vence: o que já entrou fica na fila, mas o resultado é o erro', () => {
    expect(mergeSiteEnrichResults([ok(200), err('rate_limited'), ok(5)])).toEqual({ ok: false, error: 'rate_limited', enqueued_before: 200 })
  })

  it('lista vazia: nada entrou', () => {
    expect(mergeSiteEnrichResults([])).toEqual({ ok: true, enqueued: 0, quota_exhausted: false })
  })

  it('erro no meio: o resultado é o erro, mas lembra quantos leads JÁ entraram (a cota deles já foi gasta)', () => {
    expect(mergeSiteEnrichResults([ok(200), ok(150), err('rate_limited')])).toEqual({ ok: false, error: 'rate_limited', enqueued_before: 350 })
    // erro no primeiro lote: nada entrou antes, o campo nem aparece
    expect(mergeSiteEnrichResults([err('forbidden')])).toEqual({ ok: false, error: 'forbidden' })
  })
})

describe('chunkLeadIds', () => {
  it('divide no teto do servidor (200) e preserva a ordem', () => {
    const ids = Array.from({ length: 450 }, (_, i) => `id-${i}`)
    const chunks = chunkLeadIds(ids)
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 50])
    expect(chunks.flat()).toEqual(ids)
  })

  it('remove repetidos e vazios', () => {
    expect(chunkLeadIds(['a', 'b', 'a', '', 'c'])).toEqual([['a', 'b', 'c']])
  })

  it('sem ids: nenhum lote', () => {
    expect(chunkLeadIds([])).toEqual([])
  })
})

describe('safeSocialHref', () => {
  // Espelha as regras EXATAS de public.lead_social_url_ok (migration 605): o banco só guarda estas formas canônicas.
  it('aceita só a forma canônica de cada rede', () => {
    expect(safeSocialHref('https://www.instagram.com/lojaexemplo/', 'instagram')).toBe('https://www.instagram.com/lojaexemplo/')
    expect(safeSocialHref('https://www.facebook.com/lojaexemplo', 'facebook')).toBe('https://www.facebook.com/lojaexemplo')
    expect(safeSocialHref('https://www.linkedin.com/company/exemplo/', 'linkedin')).toBe('https://www.linkedin.com/company/exemplo/')
    expect(safeSocialHref('https://wa.me/5511988887777', 'whatsapp')).toBe('https://wa.me/5511988887777')
  })

  it('recusa esquema perigoso, http puro, credenciais, porta, query, fragmento e domínio de fachada', () => {
    const bad = [
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'http://www.instagram.com/x/',
      'https://user:pass@www.instagram.com/x/',
      'https://www.instagram.com:8443/x/',
      'https://www.instagram.com/x/?utm=1',
      'https://www.instagram.com/x/#frag',
      'https://instagram.com.evil.example/x/',
      'https://evilinstagram.com/x/',
      'https://www.instagram.com.br/x/',
      'https://instagram.com/x/',
      'https://m.instagram.com/x/',
      'not a url',
      '',
    ]
    for (const raw of bad) expect(safeSocialHref(raw, 'instagram'), raw).toBeNull()
  })

  it('recusa subdomínio e redirecionador do Facebook (l.facebook.com/l.php?u=…) e links de compartilhamento', () => {
    const bad = [
      'https://l.facebook.com/l.php?u=https%3A%2F%2Fevil.example',
      'https://m.facebook.com/lojaexemplo',
      'https://facebook.com/lojaexemplo',
      'https://www.facebook.com/sharer/sharer.php',
      'https://www.facebook.com/sharer',
      'https://www.facebook.com/l.php',
      'https://www.facebook.com/dialog',
      'https://www.facebook.com/plugins',
      'https://www.facebook.com/profile.php',
      'https://www.facebook.com/tr',
    ]
    for (const raw of bad) expect(safeSocialHref(raw, 'facebook'), raw).toBeNull()
  })

  it('recusa páginas de sistema do Instagram (p, reel, explore…) tratadas como se fossem perfis', () => {
    for (const handle of ['p', 'reel', 'reels', 'explore', 'accounts', 'stories', 'tv', 'direct']) {
      expect(safeSocialHref(`https://www.instagram.com/${handle}/`, 'instagram'), handle).toBeNull()
    }
  })

  it('a rede precisa casar com o tipo: link do Facebook não passa como Instagram', () => {
    expect(safeSocialHref('https://www.facebook.com/lojaexemplo', 'instagram')).toBeNull()
    expect(safeSocialHref('https://www.instagram.com/lojaexemplo/', 'whatsapp')).toBeNull()
  })

  it('LinkedIn só de empresa (perfil pessoal não entra)', () => {
    expect(safeSocialHref('https://www.linkedin.com/in/fulano/', 'linkedin')).toBeNull()
  })

  it('WhatsApp só wa.me com 10 a 15 dígitos (api.whatsapp.com e texto não entram); vazio/nulo devolve null', () => {
    expect(safeSocialHref('https://api.whatsapp.com/send?phone=5511988887777', 'whatsapp')).toBeNull()
    expect(safeSocialHref('https://wa.me/123', 'whatsapp')).toBeNull()
    expect(safeSocialHref('https://wa.me/5511988887777?text=oi', 'whatsapp')).toBeNull()
    expect(safeSocialHref(null, 'whatsapp')).toBeNull()
    expect(safeSocialHref(undefined, 'facebook')).toBeNull()
  })
})

// As RPCs devolvem jsonb: nunca se confia no formato — qualquer coisa fora do contrato vira "desligado"/erro, nunca um botão ligado.
describe('parseSiteEnrichStatus', () => {
  it('lê o estado completo', () => {
    expect(parseSiteEnrichStatus({ enabled: true, can_enrich: true, quota_limit: 900, quota_used: 12 }))
      .toEqual({ enabled: true, can_enrich: true, quota_limit: 900, quota_used: 12 })
  })

  it('só liga com booleano verdadeiro de verdade (string "true", 1 e null não ligam)', () => {
    for (const bad of ['true', 1, null, undefined, {}, [], 'on']) {
      expect(parseSiteEnrichStatus({ enabled: bad, can_enrich: bad }), String(bad)).toEqual({ enabled: false, can_enrich: false })
    }
  })

  it('resposta fora do contrato: tudo desligado', () => {
    for (const bad of [null, undefined, 'x', 42, []]) expect(parseSiteEnrichStatus(bad)).toEqual({ enabled: false, can_enrich: false })
  })

  it('cota só entra se for número finito', () => {
    expect(parseSiteEnrichStatus({ enabled: true, can_enrich: true, quota_limit: '900', quota_used: Number.NaN }))
      .toEqual({ enabled: true, can_enrich: true })
  })
})

describe('parseSiteEnrichResult', () => {
  it('sucesso com cota', () => {
    expect(parseSiteEnrichResult({ ok: true, enqueued: 2, quota_limit: 900, quota_used: 5 })).toEqual({ ok: true, enqueued: 2, quota_limit: 900, quota_used: 5 })
    expect(parseSiteEnrichResult({ ok: true, enqueued: 0, quota_exhausted: true, quota_limit: 30, quota_used: 30 }))
      .toEqual({ ok: true, enqueued: 0, quota_exhausted: true, quota_limit: 30, quota_used: 30 })
  })

  it('erro do servidor, com o máximo quando vier', () => {
    expect(parseSiteEnrichResult({ ok: false, error: 'forbidden' })).toEqual({ ok: false, error: 'forbidden' })
    expect(parseSiteEnrichResult({ ok: false, error: 'batch_too_large', max: 200 })).toEqual({ ok: false, error: 'batch_too_large', max: 200 })
  })

  it('formato inesperado vira erro desconhecido (nunca sucesso)', () => {
    for (const bad of [null, undefined, 'ok', 3, [], {}, { ok: true }, { ok: true, enqueued: '2' }, { ok: true, enqueued: -1 }, { ok: false }]) {
      expect(parseSiteEnrichResult(bad), JSON.stringify(bad)).toEqual({ ok: false, error: 'unknown' })
    }
  })
})

describe('siteEnrichErrorFromRpc', () => {
  it('42501 de assinatura vira payment_required; outro 42501 vira forbidden', () => {
    expect(siteEnrichErrorFromRpc({ code: '42501', message: 'Você não tem permissão: a assinatura da organização não está em dia' })).toEqual({ ok: false, error: 'payment_required' })
    expect(siteEnrichErrorFromRpc({ code: '42501', message: 'permission denied for function request_lead_enrichment' })).toEqual({ ok: false, error: 'forbidden' })
  })

  it('qualquer outro erro: desconhecido', () => {
    expect(siteEnrichErrorFromRpc({ code: '500', message: 'boom' })).toEqual({ ok: false, error: 'unknown' })
    expect(siteEnrichErrorFromRpc(null)).toEqual({ ok: false, error: 'unknown' })
  })
})

// O que a tela diz quando a marca de leitura do lead muda (a leitura terminou): não pode dizer "concluída" para uma leitura que falhou.
describe('describeEnrichmentCompletion', () => {
  it('found: sucesso', () => {
    expect(describeEnrichmentCompletion('found').kind).toBe('success')
    expect(describeEnrichmentCompletion('found').message).toMatch(/encontr/i)
  })
  it('empty: informativo, sem fingir que achou algo', () => {
    const out = describeEnrichmentCompletion('empty')
    expect(out.kind).toBe('info')
    expect(out.message).toMatch(/nada/i)
  })
  it('skipped: informativo, avisa que o site deu erro ou não permite a leitura e que paramos sem insistir (regra de 09/10/2026)', () => {
    const out = describeEnrichmentCompletion('skipped')
    expect(out.kind).toBe('info')
    expect(out.message).toMatch(/não foi possível ler o site/i)
    expect(out.message).toMatch(/respondeu com erro/i)
    expect(out.message).toMatch(/sem insistir/i)
    expect(out.message).not.toMatch(/—|–/) // sem travessão (pedido do dono)
  })
  it('failed: erro (nunca "concluída com sucesso")', () => {
    const out = describeEnrichmentCompletion('failed')
    expect(out.kind).toBe('error')
    expect(out.message).not.toMatch(/conclu[ií]da?/i)
  })
  it('desfecho desconhecido ou ausente: informativo genérico', () => {
    for (const r of [null, undefined, 'qualquer']) {
      expect(describeEnrichmentCompletion(r).kind).toBe('info')
    }
  })
})

describe('siteEnrichResultLabel', () => {
  it('traduz os desfechos gravados no lead e ignora o desconhecido', () => {
    expect(siteEnrichResultLabel('found')).toMatch(/encontr/i)
    expect(siteEnrichResultLabel('empty')).toMatch(/nada/i)
    expect(siteEnrichResultLabel('skipped')).toMatch(/não/i)
    expect(siteEnrichResultLabel('failed')).toMatch(/falh/i)
    expect(siteEnrichResultLabel('qualquer')).toBeNull()
    expect(siteEnrichResultLabel(null)).toBeNull()
  })
})
