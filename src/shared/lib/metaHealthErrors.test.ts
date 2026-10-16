// src/shared/lib/metaHealthErrors.test.ts
import { describe, it, expect } from 'vitest'
import { extractMetaHealthErrors, formatMetaHealthErrorLabel } from './metaHealthErrors'

describe('extractMetaHealthErrors', () => {
  it('extrai error_code e error_description de todas as entidades', () => {
    const health = {
      entities: [
        { entity_type: 'PHONE_NUMBER', can_send_message: 'AVAILABLE', errors: [] },
        { entity_type: 'WABA', can_send_message: 'LIMITED', errors: [{ error_code: 141010, error_description: 'business not verified' }] },
      ],
    }
    expect(extractMetaHealthErrors(health)).toEqual([{ code: 141010, description: 'business not verified' }])
  })

  it('dedupe por error_code entre entidades diferentes', () => {
    const health = {
      entities: [
        { entity_type: 'PHONE_NUMBER', can_send_message: 'LIMITED', errors: [{ error_code: 141010 }] },
        { entity_type: 'WABA', can_send_message: 'LIMITED', errors: [{ error_code: 141010 }] },
      ],
    }
    expect(extractMetaHealthErrors(health)).toEqual([{ code: 141010, description: null }])
  })

  it('error_description ausente vira null, nunca undefined/string vazia assumida', () => {
    const health = { entities: [{ entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 999999 }] }] }
    expect(extractMetaHealthErrors(health)).toEqual([{ code: 999999, description: null }])
  })

  it('wabaHealth null -> lista vazia', () => {
    expect(extractMetaHealthErrors(null)).toEqual([])
  })

  it('sem campo entities -> lista vazia', () => {
    expect(extractMetaHealthErrors({})).toEqual([])
  })

  it('entities nao e array -> lista vazia, nunca lanca', () => {
    expect(extractMetaHealthErrors({ entities: 'nao-e-array' })).toEqual([])
  })

  it('errors nao e array numa entidade -> ignora so essa entidade, nunca lanca', () => {
    const health = {
      entities: [
        { entity_type: 'WABA', can_send_message: 'BLOCKED', errors: 'nao-e-array' },
        { entity_type: 'PHONE_NUMBER', can_send_message: 'LIMITED', errors: [{ error_code: 141010 }] },
      ],
    }
    expect(extractMetaHealthErrors(health)).toEqual([{ code: 141010, description: null }])
  })

  it('error_code nao numerico e ignorado', () => {
    const health = { entities: [{ entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 'nao-e-numero' }] }] }
    expect(extractMetaHealthErrors(health)).toEqual([])
  })
})

describe('formatMetaHealthErrorLabel', () => {
  it('codigo 141006 (pagamento) -> texto curado em portugues', () => {
    expect(formatMetaHealthErrorLabel({ code: 141006, description: 'payment' }))
      .toBe('Forma de pagamento com erro no WhatsApp Manager')
  })

  it('codigo 141010 (negocio nao verificado) -> texto curado em portugues', () => {
    expect(formatMetaHealthErrorLabel({ code: 141010, description: 'business not verified' }))
      .toBe('Negócio não verificado pela Meta')
  })

  it('codigo desconhecido com descricao da Meta -> mostra a descricao', () => {
    expect(formatMetaHealthErrorLabel({ code: 555555, description: 'some new Meta reason' }))
      .toBe('Meta reportou: "some new Meta reason" (código 555555)')
  })

  it('codigo desconhecido sem descricao -> fallback generico com o codigo', () => {
    expect(formatMetaHealthErrorLabel({ code: 555555, description: null }))
      .toBe('Meta reportou um problema (código 555555) — confira os detalhes no WhatsApp Manager')
  })
})
