import { beforeEach, describe, expect, it, vi } from 'vitest'

// Pede o enriquecimento em lotes de 200 e devolve o resultado somado; o primeiro erro interrompe (o que já entrou continua na fila).
const rpc = vi.fn()
vi.mock('@/shared/lib/supabase', () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }))

import { fetchSiteEnrichStatus, requestSiteEnrichment } from './siteEnrichmentApi'

const ids = (n: number) => Array.from({ length: n }, (_, i) => `lead-${i}`)

describe('requestSiteEnrichment', () => {
  beforeEach(() => rpc.mockReset())

  it('um pedido por lote de 200, na ordem, e soma o que entrou', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, enqueued: 200, quota_limit: 900, quota_used: 200 }, error: null })
    rpc.mockResolvedValueOnce({ data: { ok: true, enqueued: 40, quota_limit: 900, quota_used: 240 }, error: null })
    const result = await requestSiteEnrichment(ids(240))
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[0][0]).toBe('request_lead_enrichment')
    expect((rpc.mock.calls[0][1] as { p_lead_ids: string[] }).p_lead_ids).toHaveLength(200)
    expect((rpc.mock.calls[1][1] as { p_lead_ids: string[] }).p_lead_ids).toEqual(ids(240).slice(200))
    expect(result).toMatchObject({ ok: true, enqueued: 240, quota_used: 240 })
  })

  it('erro de negócio no 1º lote: devolve o erro e NÃO pede os próximos', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'rate_limited' }, error: null })
    const result = await requestSiteEnrichment(ids(450))
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ ok: false, error: 'rate_limited' })
  })

  it('cota esgotada num lote: NÃO pede os lotes seguintes (cada um gastaria um pedido do limite à toa)', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, enqueued: 120, quota_limit: 900, quota_used: 900, quota_exhausted: true }, error: null })
    const result = await requestSiteEnrichment(ids(450))
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ ok: true, enqueued: 120, quota_exhausted: true })
  })

  it('erro no 2º lote: devolve o erro lembrando os 200 que já entraram no 1º', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, enqueued: 200, quota_limit: 900, quota_used: 200 }, error: null })
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'rate_limited' }, error: null })
    const result = await requestSiteEnrichment(ids(450))
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ ok: false, error: 'rate_limited', enqueued_before: 200 })
  })

  it('exceção 42501 do banco (assinatura sem pagamento) vira payment_required', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'Você não tem permissão: a assinatura da organização não está em dia' } })
    expect(await requestSiteEnrichment(ids(3))).toEqual({ ok: false, error: 'payment_required' })
  })

  it('resposta fora do contrato é erro, nunca sucesso', async () => {
    rpc.mockResolvedValueOnce({ data: 'ok', error: null })
    expect(await requestSiteEnrichment(ids(3))).toEqual({ ok: false, error: 'unknown' })
  })

  it('sem ids não chama o banco', async () => {
    expect(await requestSiteEnrichment([])).toMatchObject({ ok: true, enqueued: 0 })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('fetchSiteEnrichStatus', () => {
  beforeEach(() => rpc.mockReset())

  it('lê o estado da RPC do usuário', async () => {
    rpc.mockResolvedValueOnce({ data: { enabled: true, can_enrich: true, quota_limit: 900, quota_used: 3 }, error: null })
    expect(await fetchSiteEnrichStatus()).toEqual({ enabled: true, can_enrich: true, quota_limit: 900, quota_used: 3 })
    expect(rpc.mock.calls[0][0]).toBe('get_my_site_enrich_status')
  })

  it('falha da consulta: desligado (o botão some), sem lançar para a tela', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    expect(await fetchSiteEnrichStatus()).toEqual({ enabled: false, can_enrich: false })
  })
})
