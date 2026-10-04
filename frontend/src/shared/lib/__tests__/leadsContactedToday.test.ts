import { describe, it, expect, vi } from 'vitest'
import { fetchLeadsContactedToday } from '../leadsContactedToday'

describe('fetchLeadsContactedToday', () => {
  it('retorna um Set com os lead_ids encontrados', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ lead_id: 'lead-1' }, { lead_id: 'lead-2' }],
      error: null,
    })
    const fakeClient = { rpc } as unknown as Parameters<typeof fetchLeadsContactedToday>[0]

    const result = await fetchLeadsContactedToday(fakeClient, ['lead-1', 'lead-2', 'lead-3'], 'inst-1')

    expect(result).toEqual(new Set(['lead-1', 'lead-2']))
    expect(rpc).toHaveBeenCalledWith('get_leads_contacted_today', {
      p_lead_ids: ['lead-1', 'lead-2', 'lead-3'],
      p_instance_id: 'inst-1',
    })
  })

  it('retorna Set vazio sem chamar a RPC quando leadIds está vazio', async () => {
    const rpc = vi.fn()
    const fakeClient = { rpc } as unknown as Parameters<typeof fetchLeadsContactedToday>[0]

    const result = await fetchLeadsContactedToday(fakeClient, [], 'inst-1')

    expect(result).toEqual(new Set())
    expect(rpc).not.toHaveBeenCalled()
  })

  it('propaga o erro da RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: new Error('falhou') })
    const fakeClient = { rpc } as unknown as Parameters<typeof fetchLeadsContactedToday>[0]

    await expect(fetchLeadsContactedToday(fakeClient, ['lead-1'], 'inst-1')).rejects.toThrow('falhou')
  })
})
