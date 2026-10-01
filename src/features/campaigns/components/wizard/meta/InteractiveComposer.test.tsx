import { describe, it, expect, vi } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { toast } from 'sonner'
import { InteractiveComposer } from './InteractiveComposer'
import type { InteractiveMessage } from '@/shared/lib/interactive/types'

// Mesmo raciocínio de useMetaMessageState.test.ts/TemplateBindingsForm.test.tsx:
// @testing-library/react não é dependência deste projeto e não há precedente
// de teste de componente com biblioteca de query -- em vez de instalar
// dependência nova, monta no DOM real via react-dom/client + act e interage
// com eventos nativos.

function renderIntoDom(el: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(el)
  })
  return { container, root }
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function findKindButton(container: Element, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button[role="tab"]')).find(
    b => b.textContent?.includes(label),
  )
  if (!btn) throw new Error(`Chip "${label}" não encontrado`)
  return btn as HTMLButtonElement
}

const noopUpload = () => Promise.resolve('')

describe('InteractiveComposer', () => {
  it('renderiza o InteractiveKindPicker e nenhum editor quando value é null', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null,
        onChange: () => {},
        onUploadCarouselImage: noopUpload,
      }),
    )
    expect(container.querySelector('[role="tablist"]')).not.toBeNull()
    // Nenhum dos editores (inputs de texto de botão, por ex.) deve existir.
    expect(container.querySelector('input')).toBeNull()
  })

  it('selecionar um kind chama onChange com uma InteractiveMessage válida daquele kind', () => {
    const onChange = vi.fn()
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null,
        onChange,
        onUploadCarouselImage: noopUpload,
      }),
    )
    click(findKindButton(container, 'Botões de resposta'))
    expect(onChange).toHaveBeenCalledTimes(1)
    const next = onChange.mock.calls[0][0] as InteractiveMessage
    expect(next.kind).toBe('reply')
    expect(next.buttons?.length).toBe(2)
  })

  it('trocar de kind A pra B e voltar pra A preserva o conteúdo que A tinha antes da troca (via stash interno)', () => {
    // Prova a correção do bug de B (sequência): lá `switchKind(s.interactive ?? null, kind, {})`
    // sempre passava stash vazio, perdendo conteúdo ao trocar de tipo e voltar.
    // Aqui o stash é interno ao componente (useState dentro do InteractiveComposer)
    // e sobrevive entre re-renders -- por isso o wrapper controlado abaixo só
    // repassa value/onChange, nunca precisa saber do stash.
    function Wrapper() {
      const [value, setValue] = React.useState<InteractiveMessage | null>(null)
      return React.createElement(InteractiveComposer, {
        value,
        onChange: setValue,
        onUploadCarouselImage: noopUpload,
      })
    }
    const { container } = renderIntoDom(React.createElement(Wrapper))

    function buttonCount(): number {
      return container.querySelectorAll('input[placeholder="Rótulo do botão"]').length
    }

    // 1. Seleciona "Botões de resposta" (nasce com 2 botões via makeEmpty).
    click(findKindButton(container, 'Botões de resposta'))
    expect(findKindButton(container, 'Botões de resposta').getAttribute('aria-selected')).toBe('true')
    expect(buttonCount()).toBe(2)

    // 2. Adiciona um 3º botão -- estado agora diverge do makeEmpty() padrão.
    const addButton = Array.from(container.querySelectorAll('button')).find(
      b => b.textContent?.includes('Adicionar botão'),
    )!
    click(addButton)
    expect(buttonCount()).toBe(3)

    // 3. Troca para "Enquete" -- o valor de 3 botões deveria ir pro stash interno.
    click(findKindButton(container, 'Enquete'))
    expect(findKindButton(container, 'Enquete').getAttribute('aria-selected')).toBe('true')
    expect(buttonCount()).toBe(0)

    // 4. Volta para "Botões de resposta" -- se o stash funcionou, os 3 botões
    //    voltam (não os 2 de um makeEmpty() novo).
    click(findKindButton(container, 'Botões de resposta'))
    expect(findKindButton(container, 'Botões de resposta').getAttribute('aria-selected')).toBe('true')
    expect(buttonCount()).toBe(3)
  })

  it('disabled=true desabilita o picker e não renderiza nenhum editor mesmo com value presente', () => {
    const replyValue: InteractiveMessage = {
      v: 1,
      kind: 'reply',
      buttons: [{ kind: 'reply', label: 'Confirmar', id: 'a' }],
    }
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: replyValue,
        onChange: () => {},
        disabled: true,
        onUploadCarouselImage: noopUpload,
      }),
    )
    const chip = findKindButton(container, 'Botões de resposta')
    expect(chip.disabled).toBe(true)
    // Editor não deve renderizar quando o composer está desabilitado.
    expect(container.querySelector('input[placeholder="Rótulo do botão"]')).toBeNull()
  })

  it('gateReason="warmup" + gateDayNumber=5 renderiza o aviso de warmup com o dia certo', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null,
        onChange: () => {},
        disabled: true,
        gateReason: 'warmup',
        gateDayNumber: 5,
        onUploadCarouselImage: noopUpload,
      }),
    )
    expect(container.textContent).toContain('dia 5 de 10')
  })

  it('gateReason="outside_24h_window" renderiza o aviso específico da janela de 24h da Meta', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null,
        onChange: () => {},
        disabled: true,
        gateReason: 'outside_24h_window',
        provider: 'meta_official',
        onUploadCarouselImage: noopUpload,
      }),
    )
    expect(container.textContent).toContain('janela de 24h')
  })

  it('gateReason="no_connection" renderiza o aviso de conexão', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null,
        onChange: () => {},
        disabled: true,
        gateReason: 'no_connection',
        onUploadCarouselImage: noopUpload,
      }),
    )
    expect(container.textContent).toContain('Selecione uma conexão WhatsApp conectada')
  })

  it('gateReason=undefined não renderiza nenhum aviso', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null,
        onChange: () => {},
        onUploadCarouselImage: noopUpload,
      }),
    )
    expect(container.textContent).not.toContain('aquecimento')
    expect(container.textContent).not.toContain('Selecione uma conexão WhatsApp conectada')
  })

  // Reabertura pro canal Meta (Frente 2 desta task) -- provider filtra o
  // seletor via getPickerKindsForProvider (src/shared/lib/interactive/providers.ts).
  it('provider omitido (ou "evolution") mostra os 8 tipos -- comportamento de sempre preservado', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, { value: null, onChange: () => {}, onUploadCarouselImage: noopUpload }),
    )
    expect(container.querySelectorAll('button[role="tab"]').length).toBe(8)
  })

  it('provider="meta_official" mostra só 4 tipos (reply/list/cta/carousel) e esconde PIX/Enquete/Localização/Contato', () => {
    const { container } = renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: null, onChange: () => {}, onUploadCarouselImage: noopUpload, provider: 'meta_official',
      }),
    )
    const labels = Array.from(container.querySelectorAll('button[role="tab"]')).map(b => b.textContent ?? '')
    expect(labels.length).toBe(4)
    expect(labels.some(l => l.includes('Botões de resposta'))).toBe(true)
    expect(labels.some(l => l.includes('Lista de opções'))).toBe(true)
    expect(labels.some(l => l.includes('Botões CTA'))).toBe(true)
    expect(labels.some(l => l.includes('Carrossel'))).toBe(true)
    expect(labels.some(l => l.includes('Pagamento PIX'))).toBe(false)
    expect(labels.some(l => l.includes('Enquete'))).toBe(false)
    expect(labels.some(l => l.includes('Localização'))).toBe(false)
    expect(labels.some(l => l.includes('Contato'))).toBe(false)
  })

  it('value com kind incompatível (pix) + provider="meta_official" limpa o valor e avisa via toast (nunca some calado)', () => {
    const onChange = vi.fn()
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '' as unknown as string)
    const pixValue: InteractiveMessage = {
      v: 1, kind: 'pix',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '12345678901' }],
    }
    renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: pixValue, onChange, onUploadCarouselImage: noopUpload, provider: 'meta_official',
      }),
    )
    expect(onChange).toHaveBeenCalledWith(null)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0][0])).toContain('Pagamento PIX')
    warnSpy.mockRestore()
  })

  it('value com kind compatível (reply) + provider="meta_official" NÃO dispara onChange nem toast', () => {
    const onChange = vi.fn()
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '' as unknown as string)
    const replyValue: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Sim', id: 'a' }] }
    renderIntoDom(
      React.createElement(InteractiveComposer, {
        value: replyValue, onChange, onUploadCarouselImage: noopUpload, provider: 'meta_official',
      }),
    )
    expect(onChange).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })
})
