import { describe, expect, it } from 'vitest'
import { API_SCOPE_IDS } from '../apiScopes'
import { EXPIRY_OPTIONS, createTokenSchema, defaultTokenForm, expiryDays } from '../tokenForm'
import { emptyWebhookForm, validateWebhookUrl, webhookFormSchema } from '../webhookForm'

describe('formulário de token', () => {
  it('padrão seguro: validade de 30 dias (nunca "sem expiração") e nenhum escopo marcado', () => {
    const form = defaultTokenForm()
    expect(form.expiresIn).toBe('30')
    expect(form.scopes).toEqual([])
  })

  it('cada chamada devolve um objeto novo (o array de escopos não é compartilhado)', () => {
    expect(defaultTokenForm().scopes).not.toBe(defaultTokenForm().scopes)
  })

  it('aceita nome, validade e escopos válidos', () => {
    expect(createTokenSchema.safeParse({ name: 'N8N produção', expiresIn: '365', scopes: ['leads:read'] }).success).toBe(true)
  })

  it('nome vazio ou só espaços é recusado; mais de 100 caracteres também', () => {
    expect(createTokenSchema.safeParse({ name: '   ', expiresIn: '30', scopes: ['leads:read'] }).success).toBe(false)
    expect(createTokenSchema.safeParse({ name: 'x'.repeat(101), expiresIn: '30', scopes: ['leads:read'] }).success).toBe(false)
    expect(createTokenSchema.safeParse({ name: 'x'.repeat(100), expiresIn: '30', scopes: ['leads:read'] }).success).toBe(true)
  })

  it('exige ao menos um escopo', () => {
    const result = createTokenSchema.safeParse({ name: 'ok', expiresIn: '30', scopes: [] })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0].message).toBe('Selecione ao menos um escopo')
  })

  it('validade fora das 4 opções é recusada', () => {
    expect(createTokenSchema.safeParse({ name: 'ok', expiresIn: '90', scopes: ['leads:read'] }).success).toBe(false)
  })

  it('expiryDays converte para o que a RPC espera (7, 30, 365 ou null)', () => {
    expect(EXPIRY_OPTIONS.map((o) => expiryDays(o.value))).toEqual([7, 30, 365, null])
  })

  it('o catálogo de escopos tem todos os ids que a UI pode enviar', () => {
    expect(API_SCOPE_IDS).toContain('leads:capture')
  })
})

describe('validateWebhookUrl', () => {
  it('aceita HTTPS público, com caminho e query', () => {
    expect(validateWebhookUrl('https://seu-sistema.com.br/webhooks/dizpara')).toBeNull()
    expect(validateWebhookUrl('https://hooks.exemplo.com:8443/x?y=1')).toBeNull()
  })

  it('recusa http (sem TLS), esquemas estranhos e texto solto', () => {
    expect(validateWebhookUrl('http://exemplo.com/hook')).toMatch(/https/)
    expect(validateWebhookUrl('ftp://exemplo.com')).toMatch(/https/)
    expect(validateWebhookUrl('javascript:alert(1)')).toMatch(/https/)
    expect(validateWebhookUrl('exemplo.com/hook')).toMatch(/https/)
  })

  it('recusa usuário e senha na URL', () => {
    expect(validateWebhookUrl('https://user:pass@exemplo.com/hook')).toMatch(/usuário e senha/)
    expect(validateWebhookUrl('https://token@exemplo.com/hook')).toMatch(/usuário e senha/)
  })

  it('recusa localhost e rede interna (o servidor também barra a cada entrega)', () => {
    for (const url of ['https://localhost/hook', 'https://127.0.0.1/hook', 'https://10.0.0.5/hook', 'https://192.168.1.10/hook', 'https://172.20.0.1/hook', 'https://meu-pc.local/hook']) {
      expect(validateWebhookUrl(url), url).toMatch(/pública/)
    }
    expect(validateWebhookUrl('https://172.15.0.1/hook')).toBeNull()
  })

  it('domínio público que COMEÇA com números de IP privado não é recusado; IPv6 interno e "localhost." são', () => {
    expect(validateWebhookUrl('https://10.empresa.com.br/hook')).toBeNull()
    expect(validateWebhookUrl('https://127.exemplo.com/hook')).toBeNull()
    expect(validateWebhookUrl('https://[::1]/hook')).toMatch(/pública/)
    expect(validateWebhookUrl('https://[fd00::1]/hook')).toMatch(/pública/)
    expect(validateWebhookUrl('https://[::ffff:7f00:1]/hook')).toMatch(/pública/)
    expect(validateWebhookUrl('https://localhost./hook')).toMatch(/pública/)
  })

  it('recusa vazio, espaços e URL gigante', () => {
    expect(validateWebhookUrl('')).toMatch(/Informe/)
    expect(validateWebhookUrl('https://exemplo.com/a b')).toMatch(/espaços/)
    expect(validateWebhookUrl(`https://exemplo.com/${'a'.repeat(2050)}`)).toMatch(/2048/)
  })
})

describe('formulário de endpoint de webhook', () => {
  it('começa vazio', () => {
    expect(emptyWebhookForm()).toEqual({ name: '', url: '', events: [] })
  })

  it('aceita dados válidos', () => {
    const result = webhookFormSchema.safeParse({ name: 'CRM', url: 'https://crm.exemplo.com/hook', events: ['lead.created', 'form.submitted'] })
    expect(result.success).toBe(true)
  })

  it('exige evento e recusa evento fora do catálogo', () => {
    expect(webhookFormSchema.safeParse({ name: 'CRM', url: 'https://crm.exemplo.com/hook', events: [] }).success).toBe(false)
    expect(webhookFormSchema.safeParse({ name: 'CRM', url: 'https://crm.exemplo.com/hook', events: ['lead.exploded'] }).success).toBe(false)
  })

  it('reporta o erro da URL no campo url', () => {
    const result = webhookFormSchema.safeParse({ name: 'CRM', url: 'http://crm.exemplo.com', events: ['lead.created'] })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0].path).toEqual(['url'])
  })
})
