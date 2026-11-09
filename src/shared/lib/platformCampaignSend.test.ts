import { describe, expect, it } from 'vitest'
import { describePlatformCampaignSend } from './platformCampaignSend'

describe('describePlatformCampaignSend', () => {
  it('envio sem nenhuma falha é sucesso e mostra a contagem', () => {
    expect(describePlatformCampaignSend({ recipient_count: 12, success_count: 12, failure_count: 0 })).toEqual({ kind: 'success', message: 'Enviado: 12/12' })
  })

  it('falha parcial é aviso, com a contagem e o plural certo', () => {
    expect(describePlatformCampaignSend({ recipient_count: 10, success_count: 9, failure_count: 1 })).toEqual({ kind: 'partial', message: 'Enviado: 9/10 (1 falha)' })
    expect(describePlatformCampaignSend({ recipient_count: 10, success_count: 7, failure_count: 3 })).toEqual({ kind: 'partial', message: 'Enviado: 7/10 (3 falhas)' })
  })

  it('falha TOTAL é erro (o caso do SMTP bloqueado: ok do servidor, mas 0 enviados) e aponta onde olhar', () => {
    const um = describePlatformCampaignSend({ recipient_count: 1, success_count: 0, failure_count: 1 })
    expect(um.kind).toBe('failure')
    expect(um.message).toContain('Nenhum e-mail foi enviado (1 falha)')
    expect(um.message).toContain('Admin > Sistema')
    const muitos = describePlatformCampaignSend({ recipient_count: 40, success_count: 0, failure_count: 5 })
    expect(muitos.kind).toBe('failure')
    expect(muitos.message).toContain('(5 falhas)')
  })

  it('o circuit breaker aborta antes de tentar todos: 0 enviados com falhas menores que o total continua sendo erro', () => {
    expect(describePlatformCampaignSend({ recipient_count: 500, success_count: 0, failure_count: 5 }).kind).toBe('failure')
  })

  it('audiência vazia (0 destinatários) não vira erro: não havia ninguém para enviar', () => {
    expect(describePlatformCampaignSend({ recipient_count: 0, success_count: 0, failure_count: 0 })).toEqual({ kind: 'success', message: 'Enviado: 0/0' })
  })
})
