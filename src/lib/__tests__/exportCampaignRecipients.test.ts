import { describe, it, expect } from 'vitest'
import { buildRecipientsCsv } from '../exportCampaignRecipients'

function baseRecipient(overrides: Partial<Parameters<typeof buildRecipientsCsv>[0][number]> = {}) {
  return {
    leads: { name: 'João Silva', email: 'joao@example.com', phone: '81999998888', tags: null },
    recipient_type: 'lead' as const,
    group_name: null,
    status: 'enviado' as const,
    sent_at: null,
    replied_at: null,
    error_kind: null,
    error_msg: null,
    retry_count: 0,
    variant_index: null,
    ...overrides,
  }
}

describe('buildRecipientsCsv', () => {
  it('inclui BOM UTF-8 no início da string', () => {
    const csv = buildRecipientsCsv([baseRecipient()], 'whatsapp')
    expect(csv.startsWith('﻿')).toBe(true)
  })

  it('inclui o cabeçalho correto', () => {
    const csv = buildRecipientsCsv([baseRecipient()], 'whatsapp')
    const firstLine = csv.replace('﻿', '').split('\n')[0]
    expect(firstLine).toBe(
      '"Nome","Contato","Status","Enviado em","Respondeu em","Erro (tipo)","Erro (mensagem)","Tentativas","Abriu","Clicou","Variante A/B","Tags"'
    )
  })

  it('usa telefone como contato para whatsapp e email para email', () => {
    const r = baseRecipient()
    const csvWhatsapp = buildRecipientsCsv([r], 'whatsapp')
    const csvEmail = buildRecipientsCsv([r], 'email')
    expect(csvWhatsapp.split('\n')[1]).toContain('81999998888')
    expect(csvEmail.split('\n')[1]).toContain('joao@example.com')
  })

  it('formata Abriu/Clicou com base no status', () => {
    const clicou = buildRecipientsCsv([baseRecipient({ status: 'clicou' })], 'email').split('\n')[1]
    const abriu = buildRecipientsCsv([baseRecipient({ status: 'abriu' })], 'email').split('\n')[1]
    const enviado = buildRecipientsCsv([baseRecipient({ status: 'enviado' })], 'email').split('\n')[1]
    expect(clicou).toContain('"Sim","Sim"') // Abriu=Sim,Clicou=Sim (clicar implica abrir)
    expect(abriu).toContain('"Sim","Não"')
    expect(enviado).toContain('"Não","Não"')
  })

  it('converte variant_index em letra (0=A, 1=B)', () => {
    const a = buildRecipientsCsv([baseRecipient({ variant_index: 0 })], 'whatsapp').split('\n')[1]
    const b = buildRecipientsCsv([baseRecipient({ variant_index: 1 })], 'whatsapp').split('\n')[1]
    const sem = buildRecipientsCsv([baseRecipient({ variant_index: null })], 'whatsapp').split('\n')[1]
    expect(a).toContain('"A"')
    expect(b).toContain('"B"')
    expect(sem.split(',').at(-2)).toBe('""')
  })

  it('junta tags com "; " e sanitiza campos que começam com caracteres de fórmula', () => {
    const r = baseRecipient({ leads: { name: '=cmd|calc', email: null, phone: '81999998888', tags: ['vip', '+novo'] } })
    const csv = buildRecipientsCsv([r], 'whatsapp')
    const line = csv.split('\n')[1]
    expect(line).toContain('"vip; \t+novo"')
    expect(line.startsWith('"\t=cmd|calc"')).toBe(true)
  })

  it('linha vazia quando recipients está vazio (só cabeçalho)', () => {
    const csv = buildRecipientsCsv([], 'whatsapp')
    const lines = csv.replace('﻿', '').split('\n')
    expect(lines.length).toBe(1)
  })

  it('usa group_name e "Grupo de WhatsApp" como contato para recipients de grupo', () => {
    const r = baseRecipient({
      leads: null,
      recipient_type: 'wa_group',
      group_name: 'Clientes VIP SP',
    })
    const csv = buildRecipientsCsv([r], 'whatsapp')
    const line = csv.split('\n')[1]
    expect(line.startsWith('"Clientes VIP SP","Grupo de WhatsApp"')).toBe(true)
  })

  it('usa "Grupo sem nome" quando group_name é null', () => {
    const r = baseRecipient({ leads: null, recipient_type: 'wa_group', group_name: null })
    const csv = buildRecipientsCsv([r], 'whatsapp')
    const line = csv.split('\n')[1]
    expect(line.startsWith('"Grupo sem nome"')).toBe(true)
  })
})
