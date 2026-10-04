import { describe, it, expect } from 'vitest'
import {
  DEFAULT_FOLLOWUP_RULE_INPUT,
  summarizeFollowupRule,
  validateFollowupRuleInput,
  toFollowupRuleUpsertRow,
  type FollowupRuleInput,
} from '../pipelineFollowupRules'

function input(overrides: Partial<FollowupRuleInput> = {}): FollowupRuleInput {
  return { ...DEFAULT_FOLLOWUP_RULE_INPUT, ...overrides }
}

describe('validateFollowupRuleInput', () => {
  it('regra immediate não exige delay_hours nem repeat_interval_hours', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'immediate',
      email_config_id: 'cfg-1',
      message_body: 'Teste',
    }))).toBeNull()
  })

  it('regra inactivity sem delay_hours é inválida', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: null,
      email_config_id: 'cfg-1',
      message_body: 'Teste',
    })))
      .toBe('Informe depois de quantas horas sem resposta o follow-up deve ser enviado.')
  })

  it('regra inactivity com delay_hours <= 0 é inválida', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 0,
      email_config_id: 'cfg-1',
      message_body: 'Teste',
    })))
      .toBe('O prazo precisa ser maior que zero.')
  })

  it('channel_type email sem email_config_id é inválido', () => {
    expect(validateFollowupRuleInput(input({
      channel_type: 'email',
      email_config_id: null,
      message_body: 'Teste',
    })))
      .toBe('Escolha uma configuração de e-mail.')
  })

  it('channel_type whatsapp sem instance_id é inválido', () => {
    expect(validateFollowupRuleInput(input({
      channel_type: 'whatsapp',
      instance_id: null,
      message_body: 'Teste',
    })))
      .toBe('Escolha uma conexão de WhatsApp.')
  })

  it('mensagem vazia é inválida', () => {
    expect(validateFollowupRuleInput(input({
      email_config_id: 'cfg-1',
      message_body: '   ',
    }))).toBe('Escreva o texto da mensagem.')
  })

  it('mensagem acima de 2000 caracteres é inválida', () => {
    expect(validateFollowupRuleInput(input({
      email_config_id: 'cfg-1',
      message_body: 'x'.repeat(2001),
    })))
      .toBe('A mensagem pode ter no máximo 2000 caracteres.')
  })

  it('input válido completo devolve null', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 24,
      channel_type: 'email',
      email_config_id: 'cfg-1',
      message_body: 'Teste válido',
    }))).toBeNull()
  })

  it('Fix 7: regra inactivity com max_attempts acima do teto (10) é inválida', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 24,
      max_attempts: 11,
      email_config_id: 'cfg-1',
      message_body: 'Teste',
    }))).toBe('O número máximo de tentativas não pode passar de 10.')
  })

  it('Fix 7: regra inactivity com max_attempts exatamente 10 é válida (teto inclusivo)', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 24,
      max_attempts: 10,
      email_config_id: 'cfg-1',
      message_body: 'Teste',
    }))).toBeNull()
  })

  it('whatsapp + Meta + inactivity sem template é inválido (janela de 24h sempre fechada por definição)', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 24,
      channel_type: 'whatsapp',
      instance_id: 'inst-meta',
      whatsapp_template_id: null,
      message_body: 'Teste',
    }), true)).toBe('Para a API oficial (Meta), um follow-up por inatividade exige um template aprovado (a janela de 24h já estará fechada).')
  })

  it('whatsapp + Meta + inactivity com template é válido', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 24,
      channel_type: 'whatsapp',
      instance_id: 'inst-meta',
      whatsapp_template_id: 'tpl-1',
      message_body: 'Teste',
    }), true)).toBeNull()
  })

  it('whatsapp + Meta + immediate SEM template é válido (template opcional -- o sistema checa a janela de 24h no envio)', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'immediate',
      channel_type: 'whatsapp',
      instance_id: 'inst-meta',
      whatsapp_template_id: null,
      message_body: 'Teste',
    }), true)).toBeNull()
  })

  it('whatsapp + instância não-oficial sem template é válido (template nunca exigido fora da Meta)', () => {
    expect(validateFollowupRuleInput(input({
      trigger_type: 'inactivity',
      delay_hours: 24,
      channel_type: 'whatsapp',
      instance_id: 'inst-evo',
      whatsapp_template_id: null,
      message_body: 'Teste',
    }), false)).toBeNull()
  })
})

describe('summarizeFollowupRule', () => {
  it('immediate por e-mail', () => {
    expect(summarizeFollowupRule(input({ trigger_type: 'immediate', channel_type: 'email' })))
      .toBe('Ao entrar no estágio · E-mail')
  })

  it('inactivity por whatsapp com recorrência', () => {
    expect(summarizeFollowupRule(input({
      trigger_type: 'inactivity', delay_hours: 48, channel_type: 'whatsapp',
      repeat_interval_hours: 24, max_attempts: 3,
    }))).toBe('48h sem resposta · WhatsApp · repete a cada 24h, até 3x')
  })

  it('inactivity sem recorrência (tiro único)', () => {
    expect(summarizeFollowupRule(input({ trigger_type: 'inactivity', delay_hours: 12, channel_type: 'email', repeat_interval_hours: null })))
      .toBe('12h sem resposta · E-mail')
  })
})

describe('toFollowupRuleUpsertRow', () => {
  const orgId = 'org-123'
  const status = 'active'

  it('insert (sem ruleId) — não inclui id no resultado', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input())
    expect(result).not.toHaveProperty('id')
    expect(result.org_id).toBe(orgId)
    expect(result.status).toBe(status)
  })

  it('update (com ruleId) — inclui id igual ao passado', () => {
    const ruleId = 'rule-456'
    const result = toFollowupRuleUpsertRow(orgId, status, input(), ruleId)
    expect(result.id).toBe(ruleId)
    expect(result.org_id).toBe(orgId)
  })

  it('trigger_type=immediate zera delay_hours e repeat_interval_hours mesmo com valores', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input({
      trigger_type: 'immediate',
      delay_hours: 24,
      repeat_interval_hours: 12,
    }))
    expect(result.trigger_type).toBe('immediate')
    expect(result.delay_hours).toBeNull()
    expect(result.repeat_interval_hours).toBeNull()
  })

  it('channel_type=email zera instance_id mesmo se preenchido', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input({
      channel_type: 'email',
      email_config_id: 'cfg-1',
      instance_id: 'inst-1',
    }))
    expect(result.channel_type).toBe('email')
    expect(result.email_config_id).toBe('cfg-1')
    expect(result.instance_id).toBeNull()
  })

  it('channel_type=whatsapp zera email_config_id mesmo se preenchido', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input({
      channel_type: 'whatsapp',
      email_config_id: 'cfg-1',
      instance_id: 'inst-1',
    }))
    expect(result.channel_type).toBe('whatsapp')
    expect(result.instance_id).toBe('inst-1')
    expect(result.email_config_id).toBeNull()
  })

  it('message_body é trimado (espaços nas pontas removidos)', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input({
      message_body: '   Olá mundo   ',
    }))
    expect(result.message_body).toBe('Olá mundo')
  })

  it('is_active sempre sai true no resultado', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input())
    expect(result.is_active).toBe(true)
  })

  it('channel_type=whatsapp mantém whatsapp_template_id', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input({
      channel_type: 'whatsapp',
      instance_id: 'inst-1',
      whatsapp_template_id: 'tpl-1',
    }))
    expect(result.whatsapp_template_id).toBe('tpl-1')
  })

  it('channel_type=email zera whatsapp_template_id mesmo se preenchido', () => {
    const result = toFollowupRuleUpsertRow(orgId, status, input({
      channel_type: 'email',
      email_config_id: 'cfg-1',
      whatsapp_template_id: 'tpl-1',
    }))
    expect(result.whatsapp_template_id).toBeNull()
  })
})
