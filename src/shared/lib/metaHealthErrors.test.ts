// src/shared/lib/metaHealthErrors.test.ts
import { describe, it, expect } from 'vitest'
import { extractMetaHealthReason } from './metaHealthErrors'

describe('extractMetaHealthReason', () => {
  it('error_code 141006 (pagamento) em qualquer entidade -> texto curado', () => {
    const health = {
      entities: [
        { entity_type: 'PHONE_NUMBER', can_send_message: 'AVAILABLE', errors: [] },
        { entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 141006, error_description: 'payment' }] },
      ],
    }
    expect(extractMetaHealthReason(health)).toBe('Forma de pagamento com erro no WhatsApp Manager')
  })

  it('error_code 141010 (negocio nao verificado) -> texto curado', () => {
    const health = { entities: [{ entity_type: 'WABA', can_send_message: 'LIMITED', errors: [{ error_code: 141010 }] }] }
    expect(extractMetaHealthReason(health)).toBe('Negócio não verificado pela Meta')
  })

  it('error_code desconhecido isolado (sem additional_info) -> null, nunca mostra a description bruta', () => {
    // Regressao do achado ao vivo (2026-10-16): a description de um
    // error_code nao confirmado pode ser sobre uma capacidade TOTALMENTE
    // diferente (ex.: chamada SIP) da que esta restrita (mensagens).
    const health = {
      entities: [
        {
          entity_type: 'PHONE_NUMBER',
          can_send_message: 'LIMITED',
          can_receive_call_sip: 'BLOCKED',
          errors: [{ error_code: 138024, error_description: 'WhatsApp Business calling cannot use SIP because it is not enabled' }],
        },
      ],
    }
    expect(extractMetaHealthReason(health)).toBeNull()
  })

  it('additional_info RECONHECIDO (nome de exibicao) vira texto curado em portugues, nunca o ingles cru', () => {
    const health = {
      entities: [
        {
          entity_type: 'PHONE_NUMBER',
          can_send_message: 'LIMITED',
          additional_info: ['Your display name has not been approved yet. Your message limit will increase after the display name is approved.'],
        },
      ],
    }
    expect(extractMetaHealthReason(health)).toBe('Nome de exibição ainda não aprovado pela Meta — o limite de mensagens aumenta depois da aprovação.')
  })

  it('additional_info NAO reconhecido -> null, nunca mostra o texto cru em ingles da Meta', () => {
    const health = {
      entities: [{ entity_type: 'PHONE_NUMBER', can_send_message: 'LIMITED', additional_info: ['Some brand new Meta message never seen before.'] }],
    }
    expect(extractMetaHealthReason(health)).toBeNull()
  })

  it('codigo confirmado tem prioridade sobre additional_info quando os dois existem', () => {
    const health = {
      entities: [
        {
          entity_type: 'WABA',
          can_send_message: 'BLOCKED',
          errors: [{ error_code: 141006 }],
          additional_info: ['algum aviso secundário'],
        },
      ],
    }
    expect(extractMetaHealthReason(health)).toBe('Forma de pagamento com erro no WhatsApp Manager')
  })

  it('additional_info so e lido de entidade NAO AVAILABLE -- ignora aviso de entidade saudavel', () => {
    const health = {
      entities: [
        { entity_type: 'APP', can_send_message: 'AVAILABLE', additional_info: ['aviso irrelevante de entidade saudável'] },
        { entity_type: 'PHONE_NUMBER', can_send_message: 'LIMITED' },
      ],
    }
    expect(extractMetaHealthReason(health)).toBeNull()
  })

  it('payload real (instância meta-1303584199506876, 2026-10-16): extrai o aviso de nome de exibição, ignora o erro de SIP', () => {
    const health = {
      entities: [
        {
          id: '1303584199506876',
          errors: [{ error_code: 138024, error_description: 'WhatsApp Business calling cannot use SIP because it is not enabled', possible_solution: 'Configure SIP using {PHONE_NUMBER_ID}/settings API' }],
          entity_type: 'PHONE_NUMBER',
          additional_info: ['Your display name has not been approved yet. Your message limit will increase after the display name is approved.'],
          can_send_message: 'LIMITED',
          can_receive_call_sip: 'BLOCKED',
        },
        { id: '28186340344359347', entity_type: 'WABA', can_send_message: 'AVAILABLE' },
        { id: '1126139036516601', entity_type: 'BUSINESS', can_send_message: 'AVAILABLE' },
        {
          id: '1058951126930304',
          errors: [{ error_code: 138025, error_description: 'This app cannot use SIP for WhatsApp Business calling because it has not configured a SIP server for this business phone number', possible_solution: 'Configure SIP server using {PHONE_NUMBER_ID}/settings API' }],
          entity_type: 'APP',
          can_send_message: 'AVAILABLE',
          can_receive_call_sip: 'BLOCKED',
        },
      ],
      can_send_message: 'LIMITED',
    }
    expect(extractMetaHealthReason(health)).toBe('Nome de exibição ainda não aprovado pela Meta — o limite de mensagens aumenta depois da aprovação.')
  })

  it('wabaHealth null -> null', () => {
    expect(extractMetaHealthReason(null)).toBeNull()
  })

  it('sem campo entities -> null', () => {
    expect(extractMetaHealthReason({})).toBeNull()
  })

  it('entities nao e array -> null, nunca lanca', () => {
    expect(extractMetaHealthReason({ entities: 'nao-e-array' })).toBeNull()
  })

  it('errors/additional_info com shape inesperado nao lancam', () => {
    const health = {
      entities: [
        { entity_type: 'WABA', can_send_message: 'BLOCKED', errors: 'nao-e-array', additional_info: 'tambem nao e array' },
      ],
    }
    expect(extractMetaHealthReason(health)).toBeNull()
  })
})
