import { describe, it, expect } from 'vitest'
import { buildMetaMessagePayload } from './buildMetaMessagePayload'
import type { MetaMessageState } from './useMetaMessageState'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

const TEMPLATE = { id: 'tpl-1' } as DbWhatsAppTemplate

const FREE_STATE: MetaMessageState = { mode: 'free', template: null, bindings: undefined }
const TEMPLATE_STATE: MetaMessageState = { mode: 'template', template: TEMPLATE, bindings: { v: 1, body: { '1': { src: 'fixed', value: 'Maria' } } } }
const COMBINED_STATE: MetaMessageState = { mode: 'combined', template: TEMPLATE, bindings: { v: 1, body: { '1': { src: 'lead', field: 'nome' } } } }

describe('buildMetaMessagePayload', () => {
  it('isSequence=true -> todos os campos Meta-especificos vem null, independente do resto', () => {
    const payload = buildMetaMessagePayload({ isSequence: true, waProvider: 'meta_official', state: TEMPLATE_STATE })
    expect(payload).toEqual({ whatsapp_template_id: null, message_mode: null, template_bindings: null })
  })

  it('waProvider !== meta_official -> todos os campos vem null', () => {
    const payload = buildMetaMessagePayload({ isSequence: false, waProvider: 'evolution', state: TEMPLATE_STATE })
    expect(payload).toEqual({ whatsapp_template_id: null, message_mode: null, template_bindings: null })
  })

  it('waProvider null -> todos os campos vem null', () => {
    const payload = buildMetaMessagePayload({ isSequence: false, waProvider: null, state: TEMPLATE_STATE })
    expect(payload).toEqual({ whatsapp_template_id: null, message_mode: null, template_bindings: null })
  })

  it('meta_official sem template escolhido -> whatsapp_template_id null, message_mode free, template_bindings null', () => {
    const payload = buildMetaMessagePayload({ isSequence: false, waProvider: 'meta_official', state: FREE_STATE })
    expect(payload).toEqual({ whatsapp_template_id: null, message_mode: 'free', template_bindings: null })
  })

  it('meta_official com template e modo template -> os 3 campos preenchidos', () => {
    const payload = buildMetaMessagePayload({ isSequence: false, waProvider: 'meta_official', state: TEMPLATE_STATE })
    expect(payload).toEqual({
      whatsapp_template_id: 'tpl-1',
      message_mode: 'template',
      template_bindings: TEMPLATE_STATE.bindings,
    })
  })

  it('modo combined -> message_mode combined, template_bindings e whatsapp_template_id preenchidos', () => {
    const payload = buildMetaMessagePayload({ isSequence: false, waProvider: 'meta_official', state: COMBINED_STATE })
    expect(payload).toEqual({
      whatsapp_template_id: 'tpl-1',
      message_mode: 'combined',
      template_bindings: COMBINED_STATE.bindings,
    })
  })
})
