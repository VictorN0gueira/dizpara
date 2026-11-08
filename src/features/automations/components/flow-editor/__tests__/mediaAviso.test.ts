import { describe, expect, test } from 'vitest'
import { getMediaAviso } from '../mediaAviso'
import type { FlowNodeLog } from '../types'

const no = (output?: Record<string, unknown>): FlowNodeLog => ({
  node_id: 'n1', type: 'action', status: 'success', duration_ms: 1, output,
})

describe('getMediaAviso', () => {
  test('devolve o texto que o motor mandou no output', () => {
    expect(getMediaAviso(no({ simulated: true, media_aviso: 'No envio real, a mídia seria descartada.' }))).toBe('No envio real, a mídia seria descartada.')
  })

  test('sem aviso (ausente, vazio ou que não é texto) devolve null', () => {
    expect(getMediaAviso(no())).toBeNull()
    expect(getMediaAviso(no({ simulated: true }))).toBeNull()
    expect(getMediaAviso(no({ media_aviso: '   ' }))).toBeNull()
    expect(getMediaAviso(no({ media_aviso: 123 }))).toBeNull()
    expect(getMediaAviso({ ...no(), output: null } as unknown as FlowNodeLog)).toBeNull() // o servidor devolve `output ?? null`
    expect(getMediaAviso({ ...no(), output: [] } as unknown as FlowNodeLog)).toBeNull()
  })
})
