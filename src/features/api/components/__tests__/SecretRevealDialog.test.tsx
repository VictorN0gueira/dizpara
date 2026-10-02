import { describe, expect, it, vi } from 'vitest'
import { SecretRevealDialog } from '../SecretRevealDialog'
import { buttonByText, click, mount, page, pressKey } from './domTestUtils'

const SECRET = `dzp_live_${'0123abcd'.repeat(8)}`

function renderDialog() {
  const onClose = vi.fn()
  mount(
    <SecretRevealDialog
      open
      title="Token criado"
      description="Guarde agora."
      secretLabel="Token de API"
      secret={SECRET}
      confirmLabel="Já copiei o token"
      onClose={onClose}
    >
      <p>conteúdo extra</p>
    </SecretRevealDialog>,
  )
  return { onClose }
}

function confirmCheckbox(): HTMLInputElement {
  return page().querySelector('input[type="checkbox"]') as HTMLInputElement
}

describe('SecretRevealDialog (copie agora, não será mostrado de novo)', () => {
  it('mostra o segredo, o aviso e o conteúdo extra', () => {
    renderDialog()
    expect(page().textContent).toContain(SECRET)
    expect(page().textContent).toContain('não será mostrado de novo')
    expect(page().textContent).toContain('conteúdo extra')
  })

  it('o segredo aparece como texto (nunca em atributo de URL, storage ou link)', () => {
    renderDialog()
    expect(page().querySelector('a')).toBeNull()
    expect(window.location.href).not.toContain(SECRET)
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(SECRET)
  })

  it('não deixa fechar antes da confirmação: botão desabilitado e Esc ignorado', () => {
    const { onClose } = renderDialog()
    expect(buttonByText(page(), 'Concluir').disabled).toBe(true)
    click(buttonByText(page(), 'Concluir'))
    pressKey('Escape')
    expect(onClose).not.toHaveBeenCalled()
    expect(page().textContent).toContain('Você só poderá fechar depois de confirmar')
  })

  it('o X de fechar do diálogo não existe (a única saída é a confirmação)', () => {
    renderDialog()
    expect(page().textContent).not.toContain('Fechar')
  })

  it('depois de confirmar, "Concluir" fecha uma única vez', () => {
    const { onClose } = renderDialog()
    click(confirmCheckbox())
    expect(confirmCheckbox().checked).toBe(true)
    const concluir = buttonByText(page(), 'Concluir')
    expect(concluir.disabled).toBe(false)
    click(concluir)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('depois de confirmar, Esc também fecha', () => {
    const { onClose } = renderDialog()
    click(confirmCheckbox())
    pressKey('Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('desmarcar a confirmação volta a bloquear o fechamento', () => {
    const { onClose } = renderDialog()
    click(confirmCheckbox())
    click(confirmCheckbox())
    expect(buttonByText(page(), 'Concluir').disabled).toBe(true)
    pressKey('Escape')
    expect(onClose).not.toHaveBeenCalled()
  })
})
