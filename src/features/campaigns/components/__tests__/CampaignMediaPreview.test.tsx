import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CampaignMediaPreview } from '../CampaignMediaPreview'

// "Mensagem enviada" da campanha. react-dom/client + act (sem @testing-library/react, que não é dependência deste projeto).
// O que não pode acontecer: `javascript:` virar href (executa com o CSP atual), `%` malformado derrubar a tela, e a mídia que o
// guard descartou aparecer como se tivesse sido entregue (captura de tela do dono, 2026-11-09: "Baixar" para kong:8000/x.png).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

function render(props: { url: string; type: string | null; dropped?: boolean }) {
  act(() => {
    root.render(<CampaignMediaPreview url={props.url} type={props.type} dropped={props.dropped ?? false} />)
  })
}

const links = () => Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'))

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('CampaignMediaPreview', () => {
  it('imagem https normal: mostra a prévia e o link Baixar com rel seguro', () => {
    render({ url: 'https://cdn.exemplo.com.br/foto.png', type: 'image' })
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://cdn.exemplo.com.br/foto.png')
    expect(links()).toEqual(['https://cdn.exemplo.com.br/foto.png'])
    const a = container.querySelector('a')!
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toContain('noopener')
    expect(container.textContent).toContain('foto.png')
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('vídeo e documento https: prévia/cartão com link', () => {
    render({ url: 'https://cdn.exemplo.com.br/clipe.mp4', type: 'video' })
    expect(container.querySelector('video')?.getAttribute('src')).toBe('https://cdn.exemplo.com.br/clipe.mp4')
    expect(links()).toEqual(['https://cdn.exemplo.com.br/clipe.mp4'])

    render({ url: 'https://cdn.exemplo.com.br/contrato.pdf', type: 'document' })
    expect(container.querySelector('video')).toBeNull()
    expect(links()).toEqual(['https://cdn.exemplo.com.br/contrato.pdf'])
    expect(container.textContent).toContain('PDF')
  })

  it('javascript: NUNCA vira href nem src, em nenhum tipo de mídia', () => {
    for (const type of ['image', 'video', 'document', 'audio', null]) {
      render({ url: 'javascript:alert(document.cookie)', type })
      expect(container.querySelectorAll('a')).toHaveLength(0)
      expect(container.querySelector('img')).toBeNull()
      expect(container.querySelector('video')).toBeNull()
      expect(container.innerHTML.toLowerCase()).not.toContain('href="javascript')
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Endereço da mídia inválido')
    }
  })

  it('disfarces de javascript: (maiúsculas, espaço, tabulação) também ficam sem link', () => {
    for (const url of ['JavaScript:alert(1)', '  javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:msgbox(1)']) {
      render({ url, type: 'document' })
      expect(container.querySelectorAll('a'), url).toHaveLength(0)
    }
  })

  it('% malformado no endereço não derruba a tela (decodeURIComponent lançava)', () => {
    expect(() => render({ url: 'https://cdn.exemplo.com.br/%E0%A4%A.png', type: 'image' })).not.toThrow()
    expect(container.textContent).toContain('%E0%A4%A.png')
    expect(() => render({ url: 'https://cdn.exemplo.com.br/%E0%A4%A.pdf', type: 'document' })).not.toThrow()
  })

  it('mídia descartada pelo envio: mostra o aviso, SEM prévia e SEM Baixar (o caso da captura do dono)', () => {
    render({ url: 'http://kong:8000/x.png', type: 'image', dropped: true })
    const aviso = container.querySelector('[role="status"]')
    expect(aviso?.textContent).toContain('Mídia não enviada')
    expect(aviso?.textContent).toContain('histórico de eventos')
    expect(aviso?.textContent).toContain('x.png')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelectorAll('a')).toHaveLength(0)
    expect(container.textContent).not.toContain('Baixar')
  })

  it('o aviso de mídia descartada não expõe a URL inteira (pode carregar token)', () => {
    render({ url: 'https://exemplo.com/privado/arquivo.png?token=SEGREDO123', type: 'image', dropped: true })
    expect(container.textContent).not.toContain('SEGREDO123')
    expect(container.textContent).not.toContain('exemplo.com')
  })

  it('prévia de imagem que não carrega: troca por um cartão com o nome e o link, sem imagem quebrada', () => {
    render({ url: 'https://cdn.exemplo.com.br/foto.png', type: 'image' })
    const img = container.querySelector('img')!
    act(() => {
      img.dispatchEvent(new Event('error'))
    })
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('Prévia indisponível')
    expect(links()).toEqual(['https://cdn.exemplo.com.br/foto.png'])
  })

  it('o link usa a URL NORMALIZADA, nunca o texto cru gravado (espaços, maiúsculas no esquema e no host)', () => {
    render({ url: '  HTTPS://Cdn.Exemplo.com.br/Foto Bonita.png  ', type: 'image' })
    expect(links()).toEqual(['https://cdn.exemplo.com.br/Foto%20Bonita.png'])
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://cdn.exemplo.com.br/Foto%20Bonita.png')

    render({ url: '  HTTPS://Cdn.Exemplo.com.br/Contrato Final.pdf  ', type: 'document' })
    expect(links()).toEqual(['https://cdn.exemplo.com.br/Contrato%20Final.pdf'])

    render({ url: '  HTTPS://Cdn.Exemplo.com.br/Clipe Curto.mp4  ', type: 'video' })
    expect(links()).toEqual(['https://cdn.exemplo.com.br/Clipe%20Curto.mp4'])
  })

  it('tipo ausente cai em documento', () => {
    render({ url: 'https://cdn.exemplo.com.br/a.xlsx', type: null })
    expect(links()).toEqual(['https://cdn.exemplo.com.br/a.xlsx'])
    expect(container.textContent).toContain('XLSX')
  })
})
