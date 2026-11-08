import { describe, expect, test } from 'vitest'
import { getCampaignEventMeta } from './campaignEventMeta'

describe('getCampaignEventMeta', () => {
  test('rotula media_dropped (mídia descartada pelo guard) em vez de cair no "Evento" genérico', () => {
    const meta = getCampaignEventMeta('media_dropped')
    expect(meta.label).toBe('Mídia não enviada')
    expect(meta.tone).toBe('amber')
  })

  test('tipo desconhecido cai no rótulo genérico', () => {
    expect(getCampaignEventMeta('tipo_que_nao_existe').label).toBe('Evento')
  })
})
