import { describe, it, expect } from 'vitest'
import { renderBodyText, renderCampaignEmailHtml } from '../campaignTemplateRender'

describe('renderBodyText', () => {
  it('transforma um parágrafo simples em <p>', () => {
    expect(renderBodyText('Olá mundo.')).toBe(
      '<p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">Olá mundo.</p>'
    )
  })

  it('separa dois blocos por linha em branco em dois <p>', () => {
    const html = renderBodyText('Primeiro parágrafo.\n\nSegundo parágrafo.')
    expect(html).toContain('Primeiro parágrafo.</p>')
    expect(html).toContain('Segundo parágrafo.</p>')
    expect(html.match(/<p /g)?.length).toBe(2)
  })

  it('transforma **texto** em <strong>texto</strong>', () => {
    expect(renderBodyText('Isso é **importante** aqui.')).toContain('<strong>importante</strong>')
  })

  it('transforma um bloco onde toda linha começa com "- " em lista', () => {
    const html = renderBodyText('- Primeiro item\n- Segundo item')
    expect(html).toContain('<ul')
    expect(html).toContain('<li>Primeiro item</li>')
    expect(html).toContain('<li>Segundo item</li>')
  })

  it('aplica negrito dentro de item de lista', () => {
    const html = renderBodyText('- **Radar:** captura leads automaticamente.')
    expect(html).toContain('<li><strong>Radar:</strong> captura leads automaticamente.</li>')
  })

  it('escapa HTML perigoso no texto', () => {
    const html = renderBodyText('Preço: 1 < 2 & "aspas"')
    expect(html).toContain('1 &lt; 2 &amp; &quot;aspas&quot;')
    expect(html).not.toContain('<script>')
  })

  it('não trata bloco como lista se só ALGUMAS linhas começam com "- "', () => {
    const html = renderBodyText('- Isso começa com traço\nMas isso não')
    expect(html).not.toContain('<ul')
    expect(html).toContain('<p ')
  })

  it('ignora blocos vazios (múltiplas linhas em branco seguidas)', () => {
    const html = renderBodyText('Um.\n\n\n\nDois.')
    expect(html.match(/<p /g)?.length).toBe(2)
  })
})

describe('renderCampaignEmailHtml', () => {
  it('inclui o título escapado e o corpo processado', () => {
    const html = renderCampaignEmailHtml({
      title: 'Título <teste>',
      badgeText: null,
      bodyText: 'Corpo do e-mail.',
      ctaLabel: null,
      ctaUrl: null,
    })
    expect(html).toContain('Título &lt;teste&gt;')
    expect(html).toContain('Corpo do e-mail.')
  })

  it('omite o selo quando badgeText é null', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html).not.toContain('OFERTA')
    expect(html.includes('<span')).toBe(false)
  })

  it('inclui o selo quando badgeText é preenchido', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: 'OFERTA POR TEMPO LIMITADO', bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html).toContain('OFERTA POR TEMPO LIMITADO')
  })

  it('omite o botão quando ctaLabel/ctaUrl são null', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html.includes('<a href')).toBe(false)
  })

  it('inclui o botão com o link correto quando ctaLabel/ctaUrl são preenchidos', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: 'Clique aqui', ctaUrl: 'https://dizpara.com/x',
    })
    expect(html).toContain('href="https://dizpara.com/x"')
    expect(html).toContain('>Clique aqui<')
  })

  it('mantém a barra de gradiente da marca DizPara', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html).toContain('linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F)')
    expect(html).toContain('DizPara')
  })
})
