import { describe, expect, it, vi } from 'vitest'
import { RenderBoundary } from '../RenderBoundary'
import { SecretRevealDialog } from '../SecretRevealDialog'
import { buttonByText, click, mount, page } from './domTestUtils'

function Boom(): never {
  throw new Error('quebrou ao renderizar')
}

describe('RenderBoundary', () => {
  it('contém a falha de renderização e mostra a mensagem no lugar', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount(<div><RenderBoundary message="Não deu pra exibir."><Boom /></RenderBoundary><p>irmão intacto</p></div>)
    expect(page().querySelector('[role="alert"]')?.textContent).toContain('Não deu pra exibir.')
    expect(page().textContent).toContain('irmão intacto')
    spy.mockRestore()
  })

  it('o segredo continua na tela (e o fluxo de confirmação funciona) mesmo se o conteúdo extra quebrar', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onClose = vi.fn()
    mount(
      <SecretRevealDialog open title="Token criado" description="x" secretLabel="Token de API" secret="dzp_live_abc" confirmLabel="Já copiei" onClose={onClose}>
        <Boom />
      </SecretRevealDialog>,
    )
    expect(page().textContent).toContain('dzp_live_abc')
    expect(page().textContent).toContain('o segredo acima continua válido')
    click(page().querySelector('input[type="checkbox"]') as HTMLInputElement)
    click(buttonByText(page(), 'Concluir'))
    expect(onClose).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('"Tentar novamente" aparece só quando retryable', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount(<RenderBoundary message="x" retryable><Boom /></RenderBoundary>)
    expect(page().textContent).toContain('Tentar novamente')
    spy.mockRestore()
  })
})
