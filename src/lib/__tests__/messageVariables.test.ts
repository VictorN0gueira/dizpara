import { describe, it, expect } from 'vitest'
import {
  CAMPAIGN_BODY_VARIABLES,
  AUTOMATION_WHATSAPP_VARIABLES,
  AUTOMATION_EMAIL_VARIABLES,
  AUTOMATION_NOTE_VARIABLES,
} from '../messageVariables'

describe('CAMPAIGN_BODY_VARIABLES', () => {
  it('tem exatamente as 7 tags que _shared/message-vars.ts sabe interpolar', () => {
    expect(CAMPAIGN_BODY_VARIABLES.map(v => v.tag)).toEqual([
      '{nome}', '{email}', '{telefone}', '{cidade}', '{empresa}', '{data}', '{hora}',
    ])
  })

  it('as 5 variáveis de lead são marcadas leadOnly; data/hora não', () => {
    const leadOnlyTags = CAMPAIGN_BODY_VARIABLES.filter(v => v.leadOnly).map(v => v.tag)
    expect(leadOnlyTags).toEqual(['{nome}', '{email}', '{telefone}', '{cidade}', '{empresa}'])
    const naoLeadOnly = CAMPAIGN_BODY_VARIABLES.filter(v => !v.leadOnly).map(v => v.tag)
    expect(naoLeadOnly).toEqual(['{data}', '{hora}'])
  })
})

describe('listas de variáveis de automação (escopo distinto de campanhas)', () => {
  it('AUTOMATION_WHATSAPP_VARIABLES', () => {
    expect(AUTOMATION_WHATSAPP_VARIABLES).toEqual(['{nome}', '{email}', '{telefone}', '{status}', '{score}', '{tags}'])
  })

  it('AUTOMATION_EMAIL_VARIABLES', () => {
    expect(AUTOMATION_EMAIL_VARIABLES).toEqual(['{nome}', '{email}', '{status}', '{score}'])
  })

  it('AUTOMATION_NOTE_VARIABLES', () => {
    expect(AUTOMATION_NOTE_VARIABLES).toEqual(['{nome}', '{email}', '{status}', '{score}', '{tags}'])
  })

  it('nenhuma lista de automação inclui {cidade}/{empresa}/{data}/{hora} — trigger-processor não resolve essas', () => {
    const all = [...AUTOMATION_WHATSAPP_VARIABLES, ...AUTOMATION_EMAIL_VARIABLES, ...AUTOMATION_NOTE_VARIABLES]
    expect(all).not.toContain('{cidade}')
    expect(all).not.toContain('{empresa}')
    expect(all).not.toContain('{data}')
    expect(all).not.toContain('{hora}')
  })
})
